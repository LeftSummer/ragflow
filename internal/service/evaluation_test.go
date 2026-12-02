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
	"math"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
	"unicode/utf8"

	"ragflow/internal/dao"
	"ragflow/internal/engine"
	"ragflow/internal/engine/types"
	"ragflow/internal/entity"
	"ragflow/internal/permission"
)

type fakeEvalPipeline struct {
	mu          sync.Mutex
	results     []AsyncChatResult
	calls       int
	lastQuery   string
	lastQuote   interface{}
	lastPromptQ interface{}
	delay       time.Duration
}

func (f *fakeEvalPipeline) AsyncChat(ctx context.Context, chat *entity.Chat, messages []map[string]interface{}, stream bool, kwargs map[string]interface{}) (<-chan AsyncChatResult, error) {
	if f.delay > 0 {
		select {
		case <-time.After(f.delay):
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	}
	f.mu.Lock()
	f.calls++
	if len(messages) > 0 {
		f.lastQuery, _ = messages[len(messages)-1]["content"].(string)
	}
	if kwargs != nil {
		f.lastQuote = kwargs["quote"]
	}
	if chat != nil && chat.PromptConfig != nil {
		f.lastPromptQ = chat.PromptConfig["quote"]
	}
	resCopy := append([]AsyncChatResult(nil), f.results...)
	f.mu.Unlock()

	ch := make(chan AsyncChatResult, len(resCopy))
	for _, res := range resCopy {
		ch <- res
	}
	close(ch)
	return ch, nil
}

func setupEvaluationServiceTestDB(t *testing.T) {
	t.Helper()
	db := setupServiceTestDB(t)
	if err := db.AutoMigrate(
		&entity.EvaluationDataset{},
		&entity.EvaluationCase{},
		&entity.EvaluationRun{},
		&entity.EvaluationResult{},
		&entity.Knowledgebase{},
		&entity.Chat{},
	); err != nil {
		t.Fatalf("failed to migrate evaluation models: %v", err)
	}
	pushServiceDB(t, db)
}

func createEvaluationTestKB(t *testing.T, id, tenantID string, valid bool) {
	t.Helper()
	status := string(entity.StatusValid)
	if !valid {
		status = string(entity.StatusInvalid)
	}
	if err := dao.DB.Create(&entity.Knowledgebase{
		ID:        id,
		TenantID:  tenantID,
		Name:      "kb-" + id,
		EmbdID:    "bge@default@SiliconFlow",
		CreatedBy: tenantID,
		Status:    &status,
	}).Error; err != nil {
		t.Fatalf("failed to create kb: %v", err)
	}
}

func createEvaluationTestDialog(t *testing.T, id, tenantID string) {
	t.Helper()
	status := "1"
	name := "dialog-" + id
	if err := dao.DB.Create(&entity.Chat{
		ID:           id,
		TenantID:     tenantID,
		Name:         &name,
		LLMID:        "qwen@default@SiliconFlow",
		LLMSetting:   entity.JSONMap{},
		PromptConfig: entity.JSONMap{"quote": false},
		KBIDs:        entity.JSONSlice{},
		Status:       &status,
	}).Error; err != nil {
		t.Fatalf("failed to create dialog: %v", err)
	}
}

func newEvaluationTestService(t *testing.T, runner evaluationChatRunner) *EvaluationService {
	t.Helper()
	svc := newEvaluationServiceWithRunner(runner)
	t.Cleanup(svc.Shutdown)
	return svc
}

func TestEvaluationServiceDatasetCRUD(t *testing.T) {
	setupEvaluationServiceTestDB(t)
	ctx := serviceTestContext(t, "user-1", "tenant-1")
	svc := newEvaluationTestService(t, &fakeEvalPipeline{})

	createEvaluationTestKB(t, "kb-1", "tenant-1", true)
	createEvaluationTestKB(t, "kb-2", "tenant-2", true)
	createEvaluationTestKB(t, "kb-3", "tenant-1", false)

	if _, err := svc.CreateDataset(ctx, "", "", []string{"kb-1"}); !errors.Is(err, ErrEvaluationArgument) {
		t.Fatalf("empty name error = %v, want argument error", err)
	}
	if _, err := svc.CreateDataset(ctx, strings.Repeat("a", 256), "", []string{"kb-1"}); !errors.Is(err, ErrEvaluationArgument) {
		t.Fatalf("overlong name error = %v, want argument error", err)
	}
	if _, err := svc.CreateDataset(ctx, "ds", "", []string{"kb-2"}); !errors.Is(err, ErrEvaluationArgument) {
		t.Fatalf("foreign kb error = %v, want argument error", err)
	}
	if _, err := svc.CreateDataset(ctx, "ds", "", []string{"kb-3"}); !errors.Is(err, ErrEvaluationArgument) {
		t.Fatalf("invalid kb error = %v, want argument error", err)
	}
	if _, err := svc.CreateDataset(ctx, "ds", "", nil); !errors.Is(err, ErrEvaluationArgument) {
		t.Fatalf("empty kb list error = %v, want argument error", err)
	}

	desc := "ground truth set"
	datasetID, err := svc.CreateDataset(ctx, "ds", desc, []string{"kb-1"})
	if err != nil {
		t.Fatalf("CreateDataset: %v", err)
	}
	dataset, err := svc.GetDataset(ctx, datasetID)
	if err != nil {
		t.Fatalf("GetDataset: %v", err)
	}
	if dataset.TenantID != "tenant-1" || dataset.CreatedBy != "user-1" || dataset.UserID != "user-1" {
		t.Fatalf("unexpected ownership fields: %+v", dataset)
	}
	if got := fromJSONSlice(dataset.KbIDs); len(got) != 1 || got[0] != "kb-1" {
		t.Fatalf("kb_ids roundtrip = %v", got)
	}
	if dataset.Description == nil || *dataset.Description != desc {
		t.Fatalf("description = %v", dataset.Description)
	}

	total, datasets, err := svc.ListDatasets(ctx, 1, 10, "")
	if err != nil || total != 1 || len(datasets) != 1 || datasets[0].ID != datasetID {
		t.Fatalf("list result = %d/%v (err %v)", total, datasets, err)
	}

	// Wildcard LIKE characters must be escaped.
	total, datasets, err = svc.ListDatasets(ctx, 1, 10, "%")
	if err != nil || total != 0 || len(datasets) != 0 {
		t.Fatalf("escaped wildcard search = %d/%v (err %v)", total, datasets, err)
	}

	total, datasets, err = svc.ListDatasets(ctx, 1, 10, "ground")
	if err != nil || total != 1 || len(datasets) != 1 || datasets[0].ID != datasetID {
		t.Fatalf("description search result = %d/%v (err %v)", total, datasets, err)
	}

	renamed := "ds-renamed"
	updated, err := svc.UpdateDataset(ctx, datasetID, &renamed, nil, []string{"kb-1"})
	if err != nil || updated.Name != renamed {
		t.Fatalf("UpdateDataset = %+v (err %v)", updated, err)
	}
	if _, err := svc.UpdateDataset(ctx, datasetID, nil, nil, nil); !errors.Is(err, ErrEvaluationArgument) {
		t.Fatalf("no-field update error = %v, want argument error", err)
	}

	if err := svc.DeleteDataset(ctx, datasetID); err != nil {
		t.Fatalf("DeleteDataset: %v", err)
	}
	if _, err := svc.GetDataset(ctx, datasetID); !errors.Is(err, ErrEvaluationDatasetNotFound) {
		t.Fatalf("deleted dataset error = %v, want not found", err)
	}
}

func TestEvaluationServiceCasesRoundTripAndValidation(t *testing.T) {
	setupEvaluationServiceTestDB(t)
	ctx := serviceTestContext(t, "user-1", "tenant-1")
	other := serviceTestContext(t, "user-2", "tenant-2")
	svc := newEvaluationTestService(t, &fakeEvalPipeline{})
	createEvaluationTestKB(t, "kb-1", "tenant-1", true)
	datasetID, err := svc.CreateDataset(ctx, "ds", "", []string{"kb-1"})
	if err != nil {
		t.Fatalf("CreateDataset: %v", err)
	}

	// Service-layer tenant isolation on case operations.
	if _, err := svc.ListCases(other, datasetID); !errors.Is(err, ErrEvaluationDatasetNotFound) {
		t.Fatalf("cross-tenant ListCases = %v, want not found", err)
	}
	if _, err := svc.AddCase(other, datasetID, "q", nil, nil, nil, nil); !errors.Is(err, ErrEvaluationDatasetNotFound) {
		t.Fatalf("cross-tenant AddCase = %v, want not found", err)
	}

	ref := "42"
	caseID, err := svc.AddCase(ctx, datasetID, "what is the answer?", &ref, []string{"doc-1"}, []string{"chunk-1", "chunk-2"}, entity.JSONMap{"tag": "math"})
	if err != nil {
		t.Fatalf("AddCase: %v", err)
	}
	if _, err := svc.AddCase(ctx, datasetID, "   ", nil, nil, nil, nil); !errors.Is(err, ErrEvaluationArgument) {
		t.Fatalf("empty question error = %v, want argument error", err)
	}
	if err := svc.UpdateCase(other, datasetID, caseID, EvaluationCaseUpdate{Question: "updated"}); !errors.Is(err, ErrEvaluationDatasetNotFound) {
		t.Fatalf("cross-tenant UpdateCase = %v, want not found", err)
	}
	if err := svc.UpdateCase(ctx, datasetID, caseID, EvaluationCaseUpdate{Question: "   "}); !errors.Is(err, ErrEvaluationArgument) {
		t.Fatalf("empty update question error = %v, want argument error", err)
	}
	updatedReference := "updated answer"
	updatedChunks := []string{"chunk-3"}
	if err := svc.UpdateCase(ctx, datasetID, caseID, EvaluationCaseUpdate{
		Question:         " updated question ",
		ReferenceAnswer:  &updatedReference,
		RelevantChunkIDs: &updatedChunks,
	}); err != nil {
		t.Fatalf("UpdateCase: %v", err)
	}

	cases, err := svc.ListCases(ctx, datasetID)
	if err != nil || len(cases) != 1 {
		t.Fatalf("ListCases = %v (err %v)", cases, err)
	}
	if cases[0].Question != "updated question" ||
		cases[0].ReferenceAnswer == nil ||
		*cases[0].ReferenceAnswer != updatedReference ||
		cases[0].RelevantChunkIDs[0] != "chunk-3" ||
		cases[0].RelevantDocIDs[0] != "doc-1" ||
		cases[0].Metadata["tag"] != "math" {
		t.Fatalf("UpdateCase changed unexpected fields: %#v", cases[0])
	}

	updatedDocs := []string{"doc-2", "doc-3"}
	updatedMeta := entity.JSONMap{"category": "multi_hop"}
	if err := svc.UpdateCase(ctx, datasetID, caseID, EvaluationCaseUpdate{
		Question:        "updated question",
		ReferenceAnswer: &updatedReference,
		RelevantDocIDs:  &updatedDocs,
		CaseMetadata:    &updatedMeta,
	}); err != nil {
		t.Fatalf("UpdateCase doc/metadata: %v", err)
	}
	cases, err = svc.ListCases(ctx, datasetID)
	if err != nil || len(cases) != 1 {
		t.Fatalf("ListCases after doc/metadata update = %v (err %v)", cases, err)
	}
	if len(cases[0].RelevantDocIDs) != 2 ||
		cases[0].RelevantDocIDs[0] != "doc-2" ||
		cases[0].RelevantDocIDs[1] != "doc-3" ||
		cases[0].RelevantChunkIDs[0] != "chunk-3" ||
		cases[0].Metadata["category"] != "multi_hop" {
		t.Fatalf("UpdateCase did not persist doc/metadata fields: %#v", cases[0])
	}
	payload, err := json.Marshal(cases[0])
	if err != nil {
		t.Fatal(err)
	}
	var wire map[string]interface{}
	if err := json.Unmarshal(payload, &wire); err != nil {
		t.Fatal(err)
	}
	if _, ok := wire["case_metadata"]; !ok {
		t.Fatalf("case metadata must serialize as case_metadata: %s", payload)
	}

	// ImportCases counts blank/whitespace questions in failure_count instead of silently dropping.
	success, failure, err := svc.ImportCases(ctx, datasetID, []EvaluationImportCase{
		{Question: "q2"},
		{Question: "   "},
		{Question: ""},
		{Question: "q3", ReferenceAnswer: &ref},
	})
	if err != nil || success != 2 || failure != 2 {
		t.Fatalf("ImportCases = (%d, %d, %v), want (2, 2, nil)", success, failure, err)
	}

	// Paginated listing.
	total, page1, err := svc.ListCasesPaginated(ctx, datasetID, 1, 2)
	if err != nil || total != 3 || len(page1) != 2 {
		t.Fatalf("ListCasesPaginated = (%d, %d, %v)", total, len(page1), err)
	}

	// Cross-tenant DeleteCase blocked at service layer.
	if err := svc.DeleteCase(other, datasetID, caseID); !errors.Is(err, ErrEvaluationDatasetNotFound) {
		t.Fatalf("cross-tenant DeleteCase = %v, want not found", err)
	}
	if err := svc.DeleteCase(ctx, datasetID, caseID); err != nil {
		t.Fatalf("DeleteCase: %v", err)
	}
	if err := svc.DeleteCase(ctx, datasetID, "missing"); !errors.Is(err, ErrEvaluationArgument) {
		t.Fatalf("missing case error = %v, want argument error", err)
	}
	if err := svc.UpdateCase(ctx, datasetID, caseID, EvaluationCaseUpdate{Question: "updated"}); !errors.Is(err, ErrEvaluationArgument) {
		t.Fatalf("missing UpdateCase error = %v, want argument error", err)
	}
}

func TestEvaluationRetrievalAndAnswerMetrics(t *testing.T) {
	metrics := computeRetrievalMetrics(
		[]string{"x", "a", "y", "b"},
		[]string{"a", "b", "c"},
	)
	if math.Abs(metrics["precision"]-0.5) > 1e-9 || math.Abs(metrics["recall"]-2.0/3.0) > 1e-9 {
		t.Fatalf("precision/recall = %v", metrics)
	}
	if math.Abs(metrics["f1_score"]-2*0.5*(2.0/3.0)/(0.5+2.0/3.0)) > 1e-9 {
		t.Fatalf("f1 = %v", metrics["f1_score"])
	}
	if metrics["hit_rate"] != 1.0 || math.Abs(metrics["mrr"]-0.5) > 1e-9 {
		t.Fatalf("hit_rate/mrr = %v", metrics)
	}

	// Empty answer must still record has_answer = 0.0 so averages include it.
	emptyAns := computeEvaluationMetrics("", nil, nil, nil, nil)
	if emptyAns["has_answer"] != 0.0 || emptyAns["answer_length"] != 0.0 {
		t.Fatalf("empty answer metrics = %v", emptyAns)
	}

	// Document-ID fallback when chunk IDs are omitted.
	docOnly := computeEvaluationMetrics("ok", nil, nil, []string{"doc-1", "doc-2"}, []string{"doc-2"})
	if docOnly["recall"] != 1.0 || docOnly["precision"] != 0.5 || docOnly["mrr"] != 0.5 {
		t.Fatalf("doc-level retrieval metrics = %v", docOnly)
	}
}

func TestEvaluationSummaryAndRecommendations(t *testing.T) {
	results := []entity.EvaluationResult{
		{Metrics: entity.JSONMap{"precision": 0.5, "recall": 0.25}, ExecutionTime: 2.0},
		{Metrics: entity.JSONMap{"precision": 0.9, "recall": 0.75}, ExecutionTime: 4.0},
	}
	summary := summarizeEvaluationResults(results)
	if summary["total_cases"] != 2 || summary["avg_precision"] != 0.7 || summary["avg_recall"] != 0.5 {
		t.Fatalf("summary = %v", summary)
	}

	recs := buildEvaluationRecommendations(summary)
	if len(recs) != 1 || recs[0].IssueCode != "lowRecall" || recs[0].DescriptionCode != "missingRelevantChunks" {
		t.Fatalf("recommendations = %+v", recs)
	}

	slow := entity.JSONMap{"avg_precision": 0.9, "avg_recall": 0.9, "avg_execution_time": 7.5}
	recs = buildEvaluationRecommendations(slow)
	if len(recs) != 1 || recs[0].IssueCode != "slowResponseTime" || recs[0].DescriptionParams["time"] != "7.50" {
		t.Fatalf("slow recommendations = %+v", recs)
	}
}

func TestEvaluationStartRunQuoteEnabledAndSnapshots(t *testing.T) {
	setupEvaluationServiceTestDB(t)
	ctx := serviceTestContext(t, "user-1", "tenant-1")

	runner := &fakeEvalPipeline{results: []AsyncChatResult{{
		Answer: "the answer [ID:0]",
		Reference: map[string]interface{}{"chunks": []interface{}{
			map[string]interface{}{"chunk_id": "c1", "document_id": "d1"},
			map[string]interface{}{"id": "c2", "doc_id": "d2"},
		}},
		Final: true,
		Usage: &TurnUsage{PromptTokens: 10, CompletionTokens: 4, TotalTokens: 14},
	}}}
	svc := newEvaluationTestService(t, runner)

	createEvaluationTestKB(t, "kb-1", "tenant-1", true)
	datasetID, err := svc.CreateDataset(ctx, "ds", "", []string{"kb-1"})
	if err != nil {
		t.Fatalf("CreateDataset: %v", err)
	}
	createEvaluationTestDialog(t, "dialog-2", "tenant-1")

	// Starting a run on an empty dataset must fail synchronously.
	if _, err := svc.StartRun(ctx, datasetID, "dialog-2", "empty", nil); !errors.Is(err, ErrEvaluationArgument) {
		t.Fatalf("empty dataset StartRun error = %v, want argument error", err)
	}

	ref := "expected"
	if _, err := svc.AddCase(ctx, datasetID, "q1", &ref, nil, []string{"c1", "zz"}, nil); err != nil {
		t.Fatalf("AddCase: %v", err)
	}

	runID, err := svc.StartRun(ctx, datasetID, "dialog-2", "nightly", nil)
	if err != nil {
		t.Fatalf("StartRun: %v", err)
	}

	var run entity.EvaluationRun
	deadline := time.Now().Add(5 * time.Second)
	for {
		if err := dao.DB.Where("id = ?", runID).Take(&run).Error; err != nil {
			t.Fatalf("GetRun: %v", err)
		}
		if run.Status == entity.EvaluationRunStatusCompleted || run.Status == entity.EvaluationRunStatusFailed || time.Now().After(deadline) {
			break
		}
		time.Sleep(20 * time.Millisecond)
	}
	if run.Status != entity.EvaluationRunStatusCompleted {
		t.Fatalf("run status = %s, want COMPLETED (err=%s)", run.Status, run.ErrorMessage)
	}
	if run.TotalCases != 1 || run.CompletedCases != 1 || run.FailedCases != 0 {
		t.Fatalf("unexpected run counters: %+v", run)
	}
	// Quote must be forced true into AsyncChat so Agentic/SQL RAG return chunks.
	if runner.lastQuote != true || runner.lastPromptQ != true {
		t.Fatalf("expected quote=true on pipeline call, got kwargs=%v prompt=%v", runner.lastQuote, runner.lastPromptQ)
	}

	results, err := svc.ListRunResults(ctx, runID)
	if err != nil || len(results) != 1 {
		t.Fatalf("run results = %v (err %v)", results, err)
	}
	// Result snapshots question & reference answer; citations stripped since dialog had quote=false.
	if results[0].Question != "q1" || results[0].ReferenceAnswer == nil || *results[0].ReferenceAnswer != "expected" {
		t.Fatalf("result snapshot missing: %+v", results[0])
	}
	if strings.Contains(results[0].GeneratedAnswer, "[ID:0]") {
		t.Fatalf("citations should be stripped when dialog had quote=false: %q", results[0].GeneratedAnswer)
	}
}

func TestEvaluationPipelineErrorAnswerFailsRun(t *testing.T) {
	setupEvaluationServiceTestDB(t)
	ctx := serviceTestContext(t, "user-1", "tenant-1")

	runner := &fakeEvalPipeline{results: []AsyncChatResult{{
		Answer: "**ERROR**: invalid api key",
		Final:  true,
	}}}
	svc := newEvaluationTestService(t, runner)
	createEvaluationTestKB(t, "kb-1", "tenant-1", true)
	datasetID, err := svc.CreateDataset(ctx, "ds", "", []string{"kb-1"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := svc.AddCase(ctx, datasetID, "q1", nil, nil, nil, nil); err != nil {
		t.Fatal(err)
	}
	createEvaluationTestDialog(t, "dialog-1", "tenant-1")

	runID, err := svc.StartRun(ctx, datasetID, "dialog-1", "err-run", nil)
	if err != nil {
		t.Fatal(err)
	}
	var run entity.EvaluationRun
	deadline := time.Now().Add(5 * time.Second)
	for {
		_ = dao.DB.Where("id = ?", runID).Take(&run).Error
		if run.Status == entity.EvaluationRunStatusFailed || run.Status == entity.EvaluationRunStatusCompleted || time.Now().After(deadline) {
			break
		}
		time.Sleep(20 * time.Millisecond)
	}
	if run.Status != entity.EvaluationRunStatusFailed {
		t.Fatalf("all-error run status = %s, want FAILED", run.Status)
	}
	if run.FailedCases != 1 || !strings.Contains(run.ErrorMessage, "invalid api key") {
		t.Fatalf("expected failed_cases=1 and error message, got %+v", run)
	}
}

func TestEvaluationReconcileStaleRunsRespectsHeartbeat(t *testing.T) {
	setupEvaluationServiceTestDB(t)
	ctx := serviceTestContext(t, "user-1", "tenant-1")
	now := time.Now().UnixMilli()
	old := now - int64((10 * time.Minute).Milliseconds())

	if err := dao.DB.Create(&entity.EvaluationRun{
		ID: "run-stale", DatasetID: "ds-1", DialogID: "dialog-1", Name: "stale",
		ConfigSnapshot: entity.JSONMap{}, Status: entity.EvaluationRunStatusRunning,
		HeartbeatTime: old, CreatedBy: "user-1",
	}).Error; err != nil {
		t.Fatal(err)
	}
	if err := dao.DB.Create(&entity.EvaluationRun{
		ID: "run-healthy", DatasetID: "ds-1", DialogID: "dialog-1", Name: "healthy",
		ConfigSnapshot: entity.JSONMap{}, Status: entity.EvaluationRunStatusRunning,
		HeartbeatTime: now, CreatedBy: "user-1",
	}).Error; err != nil {
		t.Fatal(err)
	}

	svc := newEvaluationTestService(t, &fakeEvalPipeline{})
	if err := svc.ReconcileStaleRuns(ctx, 5*time.Minute); err != nil {
		t.Fatalf("ReconcileStaleRuns: %v", err)
	}

	var stale, healthy entity.EvaluationRun
	_ = dao.DB.Where("id = ?", "run-stale").Take(&stale).Error
	_ = dao.DB.Where("id = ?", "run-healthy").Take(&healthy).Error
	if stale.Status != entity.EvaluationRunStatusFailed || stale.CompleteTime == nil {
		t.Fatalf("stale run not failed: %+v", stale)
	}
	if healthy.Status != entity.EvaluationRunStatusRunning {
		t.Fatalf("healthy run on another replica was clobbered: %+v", healthy)
	}
}

func TestEvaluationCancelAndDeleteRun(t *testing.T) {
	setupEvaluationServiceTestDB(t)
	ctx := serviceTestContext(t, "user-1", "tenant-1")
	other := serviceTestContext(t, "user-2", "tenant-2")
	runner := &fakeEvalPipeline{
		delay:   300 * time.Millisecond,
		results: []AsyncChatResult{{Answer: "ok", Final: true}},
	}
	svc := newEvaluationTestService(t, runner)
	createEvaluationTestKB(t, "kb-1", "tenant-1", true)
	datasetID, _ := svc.CreateDataset(ctx, "ds", "", []string{"kb-1"})
	_, _ = svc.AddCase(ctx, datasetID, "q1", nil, nil, nil, nil)
	_, _ = svc.AddCase(ctx, datasetID, "q2", nil, nil, nil, nil)
	createEvaluationTestDialog(t, "dialog-1", "tenant-1")

	runID, err := svc.StartRun(ctx, datasetID, "dialog-1", "cancel-me", nil)
	if err != nil {
		t.Fatal(err)
	}
	if err := svc.CancelRun(other, runID); !errors.Is(err, ErrEvaluationRunNotFound) {
		t.Fatalf("cross-tenant CancelRun = %v, want not found", err)
	}
	if err := svc.CancelRun(ctx, runID); err != nil {
		t.Fatalf("CancelRun: %v", err)
	}
	run, err := svc.GetRun(ctx, runID)
	if err != nil || run.Status != entity.EvaluationRunStatusCancelled {
		t.Fatalf("run after cancel = %+v (err %v)", run, err)
	}

	if err := svc.DeleteRun(ctx, runID); err != nil {
		t.Fatalf("DeleteRun: %v", err)
	}
	if _, err := svc.GetRun(ctx, runID); !errors.Is(err, ErrEvaluationRunNotFound) {
		t.Fatalf("deleted run error = %v, want not found", err)
	}
}

func TestEvaluationTenantFallsBackToUser(t *testing.T) {
	setupEvaluationServiceTestDB(t)
	ctx := permission.WithIdentity(context.Background(), "user-f", "")
	createEvaluationTestKB(t, "kb-f", "user-f", true)
	svc := newEvaluationTestService(t, &fakeEvalPipeline{})

	datasetID, err := svc.CreateDataset(ctx, "ds-f", "", []string{"kb-f"})
	if err != nil {
		t.Fatalf("CreateDataset with empty session tenant: %v", err)
	}
	if _, err := svc.GetDataset(ctx, datasetID); err != nil {
		t.Fatalf("GetDataset with empty session tenant: %v", err)
	}
}

type fakeEvaluationSearchEngine struct {
	engine.DocEngine
	search func(ctx context.Context, req *types.SearchRequest) (*types.SearchResult, error)
}

func (e *fakeEvaluationSearchEngine) Search(ctx context.Context, req *types.SearchRequest) (*types.SearchResult, error) {
	return e.search(ctx, req)
}

func TestEvaluationResolveReferences(t *testing.T) {
	setupEvaluationServiceTestDB(t)
	if err := dao.DB.AutoMigrate(&entity.Document{}); err != nil {
		t.Fatalf("migrate documents: %v", err)
	}
	ctx := serviceTestContext(t, "user-1", "tenant-1")
	createEvaluationTestKB(t, "kb-1", "tenant-1", true)
	createEvaluationTestKB(t, "kb-2", "tenant-1", true)
	svc := newEvaluationTestService(t, &fakeEvalPipeline{})

	datasetID, err := svc.CreateDataset(ctx, "ds", "", []string{"kb-1"})
	if err != nil {
		t.Fatalf("CreateDataset: %v", err)
	}

	named := "Alpha manual.pdf"
	empty := ""
	docs := []entity.Document{
		{ID: "doc-1", KbID: "kb-1", Name: &named, Type: "file", CreatedBy: "user-1", ParserConfig: entity.JSONMap{}},
		{ID: "doc-2", KbID: "kb-2", Name: &empty, Type: "file", CreatedBy: "user-1", ParserConfig: entity.JSONMap{}},
		{ID: "doc-3", KbID: "kb-1", Type: "file", CreatedBy: "user-1", ParserConfig: entity.JSONMap{}},
	}
	for i := range docs {
		if err := dao.DB.Create(&docs[i]).Error; err != nil {
			t.Fatalf("create document %s: %v", docs[i].ID, err)
		}
	}

	// Document resolution stays scoped to the dataset knowledge bases; the
	// unnamed document falls back to its id.
	refs, err := svc.ResolveReferences(ctx, datasetID, []string{"doc-1", "doc-2", "doc-3", " "}, nil)
	if err != nil {
		t.Fatalf("ResolveReferences docs: %v", err)
	}
	if len(refs.Documents) != 2 {
		t.Fatalf("documents = %+v, want doc-1 and doc-3", refs.Documents)
	}
	byID := make(map[string]EvaluationReferenceDocument, len(refs.Documents))
	for _, doc := range refs.Documents {
		byID[doc.ID] = doc
	}
	if byID["doc-1"].Name != named || byID["doc-1"].KbID != "kb-1" {
		t.Fatalf("doc-1 = %+v", byID["doc-1"])
	}
	if byID["doc-3"].Name != "doc-3" {
		t.Fatalf("unnamed doc-3 = %+v, want id fallback", byID["doc-3"])
	}

	long := strings.Repeat("内", 400)
	var captured *types.SearchRequest
	svc.docEngine = &fakeEvaluationSearchEngine{search: func(_ context.Context, req *types.SearchRequest) (*types.SearchResult, error) {
		captured = req
		return &types.SearchResult{Chunks: []map[string]interface{}{
			{"id": "chunk-1", "content_with_weight": long, "doc_id": "doc-1", "docnm_kwd": "Alpha manual.pdf"},
			{"chunk_id": "chunk-2", "content": "short body", "document_id": "doc-3", "docnm": []interface{}{"Beta"}},
			{"content": "no id row"},
		}}, nil
	}}
	refs, err = svc.ResolveReferences(ctx, datasetID, nil, []string{"chunk-1", "chunk-2", "chunk-1"})
	if err != nil {
		t.Fatalf("ResolveReferences chunks: %v", err)
	}
	if captured == nil {
		t.Fatal("engine search was not called")
	}
	if captured.Limit != 2 || !captured.IncludeUnavailable {
		t.Fatalf("search request = %+v, want deduped limit 2 with unavailable chunks", captured)
	}
	if strings.Join(captured.KbIDs, ",") != "kb-1" {
		t.Fatalf("search kb scope = %v", captured.KbIDs)
	}
	if ids, ok := captured.Filter["id"].([]string); !ok || strings.Join(ids, ",") != "chunk-1,chunk-2" {
		t.Fatalf("search id filter = %#v", captured.Filter["id"])
	}
	if len(refs.Chunks) != 2 {
		t.Fatalf("chunks = %+v", refs.Chunks)
	}
	if utf8.RuneCountInString(refs.Chunks[0].Content) != evaluationReferencePreviewRunes {
		t.Fatalf("chunk-1 content not truncated: %d runes", utf8.RuneCountInString(refs.Chunks[0].Content))
	}
	if refs.Chunks[1].ID != "chunk-2" || refs.Chunks[1].DocumentID != "doc-3" || refs.Chunks[1].DocumentName != "Beta" || refs.Chunks[1].Content != "short body" {
		t.Fatalf("chunk-2 = %+v", refs.Chunks[1])
	}

	tooMany := make([]string, maxEvaluationReferenceIDs+1)
	for i := range tooMany {
		tooMany[i] = "id-" + string(rune('a'+i%26)) + strconv.Itoa(i)
	}
	if _, err := svc.ResolveReferences(ctx, datasetID, tooMany, nil); !errors.Is(err, ErrEvaluationArgument) {
		t.Fatalf("oversized doc list error = %v, want argument error", err)
	}

	// Ids of a dataset the caller cannot see never resolve.
	if _, err := svc.ResolveReferences(ctx, "missing-dataset", []string{"doc-1"}, nil); !errors.Is(err, ErrEvaluationDatasetNotFound) {
		t.Fatalf("foreign dataset error = %v, want not found", err)
	}
}
