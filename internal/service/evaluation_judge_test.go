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
	"strings"
	"sync"
	"testing"
	"time"

	"ragflow/internal/dao"
	"ragflow/internal/entity"
	modelModule "ragflow/internal/entity/models"
)

type fakeEvalJudge struct {
	mu        sync.Mutex
	calls     int
	lastModel string
	failAll   bool
}

func judgeSystemText(messages []modelModule.Message) string {
	if len(messages) == 0 {
		return ""
	}
	text, _ := messages[0].Content.(string)
	return text
}

func (f *fakeEvalJudge) ChatForJudge(ctx context.Context, modelRef string, messages []modelModule.Message) (*modelModule.ChatResponse, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.calls++
	f.lastModel = modelRef
	if f.failAll {
		return nil, context.DeadlineExceeded
	}
	answer := `{"score": 0.5, "reason": "half supported"}`
	if strings.Contains(judgeSystemText(messages), "relevancy") {
		answer = "```json\n{\"score\": 0.9, \"reason\": \"on topic\"}\n```"
	}
	usage := &modelModule.TokenUsage{PromptTokens: 120, CompletionTokens: 8, TotalTokens: 128}
	return &modelModule.ChatResponse{Answer: &answer, Usage: usage}, nil
}

func (f *fakeEvalJudge) snapshot() (int, string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.calls, f.lastModel
}

func waitForEvaluationRun(t *testing.T, runID string, timeout time.Duration) entity.EvaluationRun {
	t.Helper()
	var run entity.EvaluationRun
	deadline := time.Now().Add(timeout)
	for {
		if err := dao.DB.Where("id = ?", runID).Take(&run).Error; err != nil {
			t.Fatalf("load run: %v", err)
		}
		if run.Status != entity.EvaluationRunStatusPending && run.Status != entity.EvaluationRunStatusRunning {
			return run
		}
		if time.Now().After(deadline) {
			t.Fatalf("run %s did not finish in time, last status %s", runID, run.Status)
		}
		time.Sleep(20 * time.Millisecond)
	}
}

func TestEvaluationJudgeParseResponse(t *testing.T) {
	if got := parseJudgeResponse(`{"score": 0.25, "reason": "x"}`); got.Err != nil || got.Score != 0.25 {
		t.Fatalf("plain json = %+v", got)
	}
	if got := parseJudgeResponse("verdict: ```json\n{\"score\": 1.4, \"reason\": \"clamped\"}\n``` done"); got.Err != nil || got.Score != 1.0 {
		t.Fatalf("fenced and clamped = %+v", got)
	}
	if got := parseJudgeResponse("I think {\"score\": 0.5} overall"); got.Err != nil || got.Score != 0.5 {
		t.Fatalf("embedded json = %+v", got)
	}
	if got := parseJudgeResponse("no json here"); got.Err == nil {
		t.Fatalf("non-json reply must error, got %+v", got)
	}
	if got := parseJudgeResponse(`{"reason": "missing score"}`); got.Err == nil {
		t.Fatalf("missing score must error, got %+v", got)
	}
}

func TestEvaluationJudgeInlineMetricsAndSummary(t *testing.T) {
	setupEvaluationServiceTestDB(t)
	ctx := serviceTestContext(t, "user-1", "tenant-1")

	runner := &fakeEvalPipeline{results: []AsyncChatResult{{
		Answer: "西电成立于1931年。",
		Reference: map[string]interface{}{"chunks": []interface{}{
			map[string]interface{}{"chunk_id": "c1", "document_id": "d1", "content": "西安电子科技大学始建于1931年。"},
		}},
		Final: true,
		Usage: &TurnUsage{PromptTokens: 10, CompletionTokens: 4, TotalTokens: 14},
	}}}
	svc := newEvaluationTestService(t, runner)
	judge := &fakeEvalJudge{}
	svc.judge = judge

	createEvaluationTestKB(t, "kb-1", "tenant-1", true)
	datasetID, err := svc.CreateDataset(ctx, "ds", "", []string{"kb-1"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := svc.AddCase(ctx, datasetID, "q1", nil, nil, nil, nil); err != nil {
		t.Fatal(err)
	}
	createEvaluationTestDialog(t, "dialog-1", "tenant-1")

	runID, err := svc.StartRun(ctx, datasetID, "dialog-1", "judged", &EvaluationJudgeOptions{Enabled: true})
	if err != nil {
		t.Fatal(err)
	}
	waitForEvaluationRun(t, runID, 5*time.Second)

	results, err := svc.ListRunResults(ctx, runID)
	if err != nil || len(results) != 1 {
		t.Fatalf("results = %v (err %v)", results, err)
	}
	metrics := results[0].Metrics
	if metrics["faithfulness"] != 0.5 || metrics["answer_relevancy"] != 0.9 {
		t.Fatalf("judge metrics missing: %v", metrics)
	}
	if results[0].TokenUsage["judge_total_tokens"] != float64(256) {
		t.Fatalf("judge token usage = %v", results[0].TokenUsage)
	}
	// Faithfulness 0.5 was fetched with the dialog's own model reference.
	if calls, model := judge.snapshot(); calls != 2 || model != "qwen@default@SiliconFlow" {
		t.Fatalf("judge calls=%d model=%q", calls, model)
	}

	run := waitForEvaluationRun(t, runID, time.Second)
	summary := run.MetricsSummary
	if summary["avg_faithfulness"] != 0.5 || summary["avg_answer_relevancy"] != 0.9 {
		t.Fatalf("summary judge averages = %v", summary)
	}
	if summary["total_tokens"] != float64(14) || summary["total_judge_tokens"] != float64(256) {
		t.Fatalf("summary token totals = %v", summary)
	}
	recommendations := buildEvaluationRecommendations(summary)
	var sawFaithfulness, sawRelevancy bool
	for _, rec := range recommendations {
		switch rec.IssueCode {
		case "lowFaithfulness":
			sawFaithfulness = true
		case "lowAnswerRelevancy":
			sawRelevancy = true
		}
	}
	if !sawFaithfulness || sawRelevancy {
		t.Fatalf("recommendations = %+v", recommendations)
	}
}

func TestEvaluationJudgeBackfillSkipsAndForce(t *testing.T) {
	setupEvaluationServiceTestDB(t)
	ctx := serviceTestContext(t, "user-1", "tenant-1")

	runner := &fakeEvalPipeline{results: []AsyncChatResult{{
		Answer: "答案内容",
		Reference: map[string]interface{}{"chunks": []interface{}{
			map[string]interface{}{"chunk_id": "c1", "content": "支持内容"},
		}},
		Final: true,
	}}}
	svc := newEvaluationTestService(t, runner)
	judge := &fakeEvalJudge{}
	svc.judge = judge

	createEvaluationTestKB(t, "kb-1", "tenant-1", true)
	datasetID, err := svc.CreateDataset(ctx, "ds", "", []string{"kb-1"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := svc.AddCase(ctx, datasetID, "q1", nil, nil, nil, nil); err != nil {
		t.Fatal(err)
	}
	createEvaluationTestDialog(t, "dialog-1", "tenant-1")

	runID, err := svc.StartRun(ctx, datasetID, "dialog-1", "plain", nil)
	if err != nil {
		t.Fatal(err)
	}
	waitForEvaluationRun(t, runID, 5*time.Second)

	updated, judged, err := svc.JudgeRun(ctx, runID, EvaluationJudgeInput{})
	if err != nil || judged != 1 {
		t.Fatalf("first backfill judged=%d err=%v", judged, err)
	}
	if updated.MetricsSummary["avg_faithfulness"] != 0.5 {
		t.Fatalf("backfilled summary = %v", updated.MetricsSummary)
	}
	if updated.ConfigSnapshot["judge_model"] != "qwen@default@SiliconFlow" {
		t.Fatalf("judge config snapshot = %v", updated.ConfigSnapshot)
	}

	if _, judged, err := svc.JudgeRun(ctx, runID, EvaluationJudgeInput{}); err != nil || judged != 0 {
		t.Fatalf("idempotent backfill judged=%d err=%v", judged, err)
	}
	if _, judged, err := svc.JudgeRun(ctx, runID, EvaluationJudgeInput{Force: true, Model: "strong@default@SiliconFlow"}); err != nil || judged != 1 {
		t.Fatalf("forced backfill judged=%d err=%v", judged, err)
	}
	if _, model := judge.snapshot(); model != "strong@default@SiliconFlow" {
		t.Fatalf("forced run must use override model, got %q", model)
	}

	// Results persisted the judge metrics across the DB round trip.
	results, err := svc.ListRunResults(ctx, runID)
	if err != nil || len(results) != 1 {
		t.Fatalf("results after backfill: %v (err %v)", results, err)
	}
	if results[0].Metrics["faithfulness"] != 0.5 || results[0].Metrics["answer_relevancy"] != 0.9 {
		t.Fatalf("persisted judge metrics = %v", results[0].Metrics)
	}
}

func TestEvaluationJudgeEmptyAnswerShortCircuit(t *testing.T) {
	runner := &fakeEvalJudge{}
	scores, tokens, errs := judgeOneResult(context.Background(), runner, "m", "q", "   ", nil, nil)
	if len(scores) != 2 || scores["faithfulness"] != 0.0 || scores["answer_relevancy"] != 0.0 || len(errs) != 0 {
		t.Fatalf("empty answer scores = %v errs=%v", scores, errs)
	}
	if len(tokens) != 0 || runner.calls != 0 {
		t.Fatalf("empty answer must not call the judge: calls=%d tokens=%v", runner.calls, tokens)
	}
}

func TestEvaluationJudgeFailuresLeaveOtherMetric(t *testing.T) {
	runner := &failingRelevancyJudge{}
	scores, _, errs := judgeOneResult(context.Background(), runner, "m", "q", "a", []map[string]interface{}{{"content": "ctx"}}, nil)
	if scores["faithfulness"] != 0.5 {
		t.Fatalf("faithfulness should survive relevancy failure: %v", scores)
	}
	if _, ok := scores["answer_relevancy"]; ok {
		t.Fatalf("failed metric must be absent: %v", scores)
	}
	if len(errs) != 1 || !strings.Contains(errs[0], "answer_relevancy") {
		t.Fatalf("errors = %v", errs)
	}
}

type failingRelevancyJudge struct{}

func (f *failingRelevancyJudge) ChatForJudge(ctx context.Context, modelRef string, messages []modelModule.Message) (*modelModule.ChatResponse, error) {
	if strings.Contains(judgeSystemText(messages), "relevancy") {
		return nil, context.DeadlineExceeded
	}
	answer := `{"score": 0.5}`
	return &modelModule.ChatResponse{Answer: &answer}, nil
}
