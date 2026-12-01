//
//  Copyright 2026 The InfiniFlow Authors. All Rights Reserved.
//
//  Licensed under the Apache License, Version 2.0 (the "License");
//  you may not use this file except in compliance with the License.
//  You may obtain a copy of the License at
//
//      http://www.apache.org/licenses/LICENSE-2.0
//
//  Unless required by applicable law or agreed to in writing, software
//  distributed under the License is distributed on an "AS IS" BASIS,
//  WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
//  See the License for the specific language governing permissions and
//  limitations under the License.
//

package service

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"sync"
	"time"

	"ragflow/internal/dao"
	"ragflow/internal/entity"
	modelModule "ragflow/internal/entity/models"
	"ragflow/internal/permission"
)

// Metric keys produced by the LLM judge and consumed by summaries and
// recommendation rules.
const (
	EvaluationMetricFaithfulness    = "faithfulness"
	EvaluationMetricAnswerRelevancy = "answer_relevancy"
	evaluationJudgePromptTokensKey  = "judge_prompt_tokens"
	evaluationJudgeCompletionKey    = "judge_completion_tokens"
	evaluationJudgeTotalTokensKey   = "judge_total_tokens"
	evaluationJudgeContextMaxRunes  = 12000
	evaluationJudgeChunkMaxRunes    = 2000
	evaluationJudgeDefaultMaxTokens = 300
	evaluationJudgeConcurrency      = 4
)

// evaluationJudgeRunner is the LLM seam the judge metrics call. Keeping it an
// interface lets unit tests fake scores without a provider round trip.
type evaluationJudgeRunner interface {
	ChatForJudge(ctx context.Context, modelRef string, messages []modelModule.Message) (*modelModule.ChatResponse, error)
}

// productionEvaluationJudge resolves the judge model through the standard
// tenant model factory and issues a synchronous, deterministic chat call.
type productionEvaluationJudge struct {
	factory *ModelFactory
}

func newProductionEvaluationJudge() *productionEvaluationJudge {
	return &productionEvaluationJudge{factory: NewModelFactory()}
}

func (p *productionEvaluationJudge) ChatForJudge(ctx context.Context, modelRef string, messages []modelModule.Message) (*modelModule.ChatResponse, error) {
	if p == nil || p.factory == nil {
		return nil, errors.New("evaluation judge: model factory not configured")
	}
	tenantID, err := requireCurrentTenantID(ctx)
	if err != nil {
		return nil, err
	}
	chatModel, err := p.factory.NewChatModel(permission.WithTenantID(ctx, tenantID), modelRef)
	if err != nil {
		return nil, fmt.Errorf("evaluation judge: resolve model %q: %w", modelRef, err)
	}
	temperature := 0.0
	maxTokens := evaluationJudgeDefaultMaxTokens
	stream := false
	config := &modelModule.ChatConfig{Temperature: &temperature, MaxTokens: &maxTokens, Stream: &stream}
	response, err := chatModel.ChatWithMessages(ctx, messages, config, nil)
	if err != nil {
		return nil, err
	}
	if response == nil {
		return nil, errors.New("evaluation judge: empty chat response")
	}
	return response, nil
}

// EvaluationJudgeOptions configures LLM-judge scoring for a run.
type EvaluationJudgeOptions struct {
	Enabled bool
	// Model overrides the judge model reference; empty falls back to the
	// dialog's llm_id captured at run start.
	Model string
}

// evaluationJudgeModelRef picks the judge model: explicit option first, then
// the assistant's own chat model captured on the dialog.
func evaluationJudgeModelRef(judge *EvaluationJudgeOptions, dialog *entity.Chat) string {
	if judge != nil && strings.TrimSpace(judge.Model) != "" {
		return strings.TrimSpace(judge.Model)
	}
	if dialog != nil {
		return dialog.LLMID
	}
	return ""
}

// EvaluationJudgeInput is the body of the judge backfill request.
type EvaluationJudgeInput struct {
	// Model overrides the judge model; empty reuses the run snapshot's llm_id.
	Model string `json:"model,omitempty"`
	// Force re-scores results that already carry judge metrics.
	Force bool `json:"force,omitempty"`
}

// JudgeRun computes the LLM-judge metrics for the stored results of a finished
// run without re-executing retrieval or generation. Results that already carry
// faithfulness are skipped unless Force is set. The run's metrics summary is
// recomputed from all results afterwards.
func (s *EvaluationService) JudgeRun(ctx context.Context, runID string, in EvaluationJudgeInput) (*entity.EvaluationRun, int, error) {
	run, err := s.GetRun(ctx, runID)
	if err != nil {
		return nil, 0, err
	}
	switch run.Status {
	case entity.EvaluationRunStatusCompleted, entity.EvaluationRunStatusFailed, entity.EvaluationRunStatusCancelled:
	default:
		return nil, 0, fmt.Errorf("%w: judge scoring requires a finished run, status is %s", ErrEvaluationArgument, run.Status)
	}
	modelRef := strings.TrimSpace(in.Model)
	if modelRef == "" {
		modelRef = strings.TrimSpace(snapshotString(run.ConfigSnapshot, "judge_model"))
	}
	if modelRef == "" {
		modelRef = strings.TrimSpace(snapshotString(run.ConfigSnapshot, "llm_id"))
	}
	if modelRef == "" {
		if dialog, derr := s.chatDAO.GetDialogByID(ctx, dao.DB, run.DialogID); derr == nil && dialog != nil {
			modelRef = dialog.LLMID
		}
	}
	if modelRef == "" {
		return nil, 0, fmt.Errorf("%w: no judge model configured for run %s", ErrEvaluationArgument, runID)
	}

	results, err := s.ListRunResults(ctx, runID)
	if err != nil {
		return nil, 0, err
	}
	if len(results) == 0 {
		return nil, 0, fmt.Errorf("%w: run has no stored results", ErrEvaluationArgument)
	}

	var mu sync.Mutex
	judged := 0
	var firstErr error
	sem := make(chan struct{}, evaluationJudgeConcurrency)
	var wg sync.WaitGroup
	for i := range results {
		result := results[i]
		if !in.Force {
			mu.Lock()
			_, already := result.Metrics[EvaluationMetricFaithfulness]
			mu.Unlock()
			if already {
				continue
			}
		}
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			sem <- struct{}{}
			defer func() { <-sem }()
			resultCtx, cancel := context.WithTimeout(ctx, s.judgeCaseTimeout())
			defer cancel()
			r := &results[idx]
			scores, tokens, judgeErrs := judgeOneResult(resultCtx, s.judge, modelRef, r.Question, r.GeneratedAnswer,
				judgeChunkMaps(r.RetrievedChunks), r.ReferenceAnswer)
			if len(scores) == 0 {
				mu.Lock()
				if firstErr == nil && len(judgeErrs) > 0 {
					firstErr = errors.New(judgeErrs[0])
				}
				mu.Unlock()
				return
			}
			metrics, tokenUsage := applyJudgeScores(r.Metrics, r.TokenUsage, scores, tokens)
			if err := dao.DB.WithContext(resultCtx).Model(&entity.EvaluationResult{}).
				Where("id = ?", r.ID).Updates(map[string]interface{}{
				"metrics":     metrics,
				"token_usage": tokenUsage,
			}).Error; err != nil {
				mu.Lock()
				if firstErr == nil {
					firstErr = err
				}
				mu.Unlock()
				return
			}
			mu.Lock()
			r.Metrics = metrics
			r.TokenUsage = tokenUsage
			judged++
			mu.Unlock()
		}(i)
	}
	wg.Wait()

	if judged == 0 {
		if firstErr != nil {
			return nil, 0, firstErr
		}
		return run, 0, nil
	}

	summary := summarizeEvaluationResults(results)
	updates := map[string]interface{}{"metrics_summary": summary}
	if run.ConfigSnapshot == nil {
		run.ConfigSnapshot = entity.JSONMap{}
	}
	run.ConfigSnapshot["judge_model"] = modelRef
	run.ConfigSnapshot["judge_enabled"] = true
	updates["config_snapshot"] = run.ConfigSnapshot
	if err := dao.DB.WithContext(ctx).Model(&entity.EvaluationRun{}).
		Where("id = ?", runID).Updates(updates).Error; err != nil {
		return nil, judged, err
	}
	run.MetricsSummary = summary
	run.ConfigSnapshot["judge_model"] = modelRef
	return run, judged, nil
}

func snapshotString(snapshot entity.JSONMap, key string) string {
	if snapshot == nil {
		return ""
	}
	value, _ := snapshot[key].(string)
	return value
}

func (s *EvaluationService) judgeCaseTimeout() time.Duration {
	if s.caseTimeout > 0 {
		return s.caseTimeout
	}
	return defaultCaseTimeout
}

const evaluationFaithfulnessPrompt = `You are a strict RAG evaluation judge scoring FAITHFULNESS.
Compare the ANSWER against the CONTEXT that the system retrieved.

Procedure:
1. Decompose the ANSWER into atomic factual claims.
2. A claim is SUPPORTED when CONTEXT provides enough information to confirm it. Paraphrasing counts; a claim that contradicts CONTEXT or invents details not present in CONTEXT does not.
3. score = supported_claims / total_claims, a number between 0.0 and 1.0.

Special rules:
- If the ANSWER makes no factual claims (for example it states the information is unavailable), score is 1.0.
- If CONTEXT is empty and the ANSWER still asserts facts, score is 0.0.

Respond with ONLY one JSON object, no other text:
{"score": <number between 0 and 1>, "reason": "<one short sentence>"}

CONTEXT:
%s

ANSWER:
%s`

const evaluationRelevancyPrompt = `You are a strict RAG evaluation judge scoring ANSWER RELEVANCY.
Judge how directly the ANSWER addresses the QUESTION.

Scoring guide:
- 1.0: the ANSWER directly and completely addresses what the QUESTION asks.
- 0.5: the ANSWER is on-topic but partial, evasive, or padded with unrelated content.
- 0.0: the ANSWER is off-topic, answers a different question, or is empty.

Special rule: if EXPECTED indicates the correct behavior is to state that the
information is unavailable, then an honest refusal scores 1.0 and a fabricated
answer scores 0.0.

Respond with ONLY one JSON object, no other text:
{"score": <number between 0 and 1>, "reason": "<one short sentence>"}

QUESTION:
%s

EXPECTED (ground-truth hint, may be empty):
%s

ANSWER:
%s`

type evaluationJudgeScore struct {
	Score  float64
	Reason string
	Err    error
}

var judgeJSONRe = regexp.MustCompile(`\{[\s\S]*\}`)

// parseJudgeResponse tolerates providers that wrap the JSON verdict in prose or
// code fences and clamps the score into [0, 1].
func parseJudgeResponse(text string) evaluationJudgeScore {
	trimmed := strings.TrimSpace(text)
	trimmed = strings.TrimPrefix(trimmed, "```json")
	trimmed = strings.TrimPrefix(trimmed, "```")
	trimmed = strings.TrimSuffix(trimmed, "```")
	payload := strings.TrimSpace(trimmed)
	if !json.Valid([]byte(payload)) {
		match := judgeJSONRe.FindString(payload)
		if match == "" {
			return evaluationJudgeScore{Err: fmt.Errorf("judge reply is not JSON: %.120s", text)}
		}
		payload = match
	}
	var verdict struct {
		Score  *float64 `json:"score"`
		Reason string   `json:"reason"`
	}
	if err := json.Unmarshal([]byte(payload), &verdict); err != nil || verdict.Score == nil {
		return evaluationJudgeScore{Err: fmt.Errorf("judge reply missing numeric score: %.120s", text)}
	}
	score := *verdict.Score
	if score < 0 {
		score = 0
	}
	if score > 1 {
		score = 1
	}
	return evaluationJudgeScore{Score: score, Reason: strings.TrimSpace(verdict.Reason)}
}

// chunkContentText extracts displayable text from a persisted or live chunk.
func chunkContentText(chunk map[string]interface{}) string {
	for _, key := range []string{"content", "content_with_weight", "content_ltks"} {
		if value, ok := chunk[key].(string); ok && strings.TrimSpace(value) != "" {
			return value
		}
	}
	return ""
}

// judgeContextText joins retrieved chunk bodies under a total rune budget so
// the faithfulness prompt stays inside the judge model's context window.
func judgeContextText(chunks []map[string]interface{}) string {
	var builder strings.Builder
	remaining := evaluationJudgeContextMaxRunes
	for _, chunk := range chunks {
		if remaining <= 0 {
			builder.WriteString("\n[context truncated]")
			break
		}
		text := chunkContentText(chunk)
		if text == "" {
			continue
		}
		textRunes := []rune(text)
		if len(textRunes) > evaluationJudgeChunkMaxRunes {
			textRunes = textRunes[:evaluationJudgeChunkMaxRunes]
		}
		if len(textRunes) > remaining {
			textRunes = textRunes[:remaining]
		}
		remaining -= len(textRunes)
		builder.WriteString("---\n")
		builder.WriteString(string(textRunes))
		builder.WriteString("\n")
	}
	return builder.String()
}

// judgeChunkMaps normalizes the two JSONSlice shapes: freshly built results
// hold map[string]interface{} directly, results reloaded from the database
// hold them behind interface{}.
func judgeChunkMaps(values entity.JSONSlice) []map[string]interface{} {
	chunks := make([]map[string]interface{}, 0, len(values))
	for _, value := range values {
		switch chunk := value.(type) {
		case map[string]interface{}:
			chunks = append(chunks, chunk)
		case entity.JSONMap:
			chunks = append(chunks, map[string]interface{}(chunk))
		}
	}
	return chunks
}

// judgeOneResult scores one persisted result with both LLM-judge metrics.
// Empty answers short-circuit without provider calls; a failure of one metric
// still returns the other.
func judgeOneResult(ctx context.Context, runner evaluationJudgeRunner, modelRef, question, answer string, chunks []map[string]interface{}, reference *string) (entity.JSONMap, map[string]int, []string) {
	scores := entity.JSONMap{}
	tokens := map[string]int{}
	var errs []string
	recordUsage := func(response *modelModule.ChatResponse) {
		if response.Usage == nil {
			return
		}
		tokens[evaluationJudgePromptTokensKey] += response.Usage.PromptTokens
		tokens[evaluationJudgeCompletionKey] += response.Usage.CompletionTokens
		tokens[evaluationJudgeTotalTokensKey] += response.Usage.TotalTokens
	}
	if strings.TrimSpace(answer) == "" {
		scores[EvaluationMetricFaithfulness] = 0.0
		scores[EvaluationMetricAnswerRelevancy] = 0.0
		return scores, tokens, nil
	}

	faithful, err := runJudgeCall(ctx, runner, modelRef, func() []modelModule.Message {
		return []modelModule.Message{
			{Role: "system", Content: "You score RAG answers for faithfulness. Always reply with the requested JSON object only."},
			{Role: "user", Content: fmt.Sprintf(evaluationFaithfulnessPrompt, judgeContextText(chunks), answer)},
		}
	})
	if err != nil {
		errs = append(errs, "faithfulness: "+err.Error())
	} else {
		scores[EvaluationMetricFaithfulness] = faithful.score
		recordUsage(faithful.usage)
		if faithful.reason != "" {
			scores["faithfulness_reason"] = faithful.reason
		}
	}

	relevant, err := runJudgeCall(ctx, runner, modelRef, func() []modelModule.Message {
		expected := ""
		if reference != nil {
			expected = *reference
		}
		return []modelModule.Message{
			{Role: "system", Content: "You score RAG answers for relevancy to the question. Always reply with the requested JSON object only."},
			{Role: "user", Content: fmt.Sprintf(evaluationRelevancyPrompt, question, expected, answer)},
		}
	})
	if err != nil {
		errs = append(errs, "answer_relevancy: "+err.Error())
	} else {
		scores[EvaluationMetricAnswerRelevancy] = relevant.score
		recordUsage(relevant.usage)
		if relevant.reason != "" {
			scores["answer_relevancy_reason"] = relevant.reason
		}
	}
	return scores, tokens, errs
}

type judgeCallOutcome struct {
	score  float64
	reason string
	usage  *modelModule.ChatResponse
}

func runJudgeCall(ctx context.Context, runner evaluationJudgeRunner, modelRef string, messages func() []modelModule.Message) (*judgeCallOutcome, error) {
	if runner == nil {
		return nil, errors.New("evaluation judge runner is not configured")
	}
	response, err := runner.ChatForJudge(ctx, modelRef, messages())
	if err != nil {
		return nil, err
	}
	answer := ""
	if response.Answer != nil {
		answer = *response.Answer
	}
	verdict := parseJudgeResponse(answer)
	if verdict.Err != nil {
		return nil, verdict.Err
	}
	return &judgeCallOutcome{score: verdict.Score, reason: verdict.Reason, usage: response}, nil
}

// applyJudgeScores merges judge metric scores and judge token usage into a
// stored result row's maps.
func applyJudgeScores(metrics entity.JSONMap, tokenUsage entity.JSONMap, scores entity.JSONMap, tokens map[string]int) (entity.JSONMap, entity.JSONMap) {
	if metrics == nil {
		metrics = entity.JSONMap{}
	}
	for key, value := range scores {
		metrics[key] = value
	}
	if len(tokens) > 0 {
		if tokenUsage == nil {
			tokenUsage = entity.JSONMap{}
		}
		for key, value := range tokens {
			tokenUsage[key] = float64(value)
		}
	}
	return metrics, tokenUsage
}
