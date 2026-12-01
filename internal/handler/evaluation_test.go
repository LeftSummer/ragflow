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

package handler

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/gin-gonic/gin"

	"ragflow/internal/common"
	"ragflow/internal/dao"
	"ragflow/internal/entity"
	"ragflow/internal/ingestion/testutil"
	"ragflow/internal/permission"
	"ragflow/internal/service"
)

func setupEvaluationHandlerTest(t *testing.T) (*gin.Engine, *service.EvaluationService) {
	t.Helper()
	gin.SetMode(gin.TestMode)
	db := testutil.SetupTestDB(t,
		&entity.EvaluationDataset{},
		&entity.EvaluationCase{},
		&entity.EvaluationRun{},
		&entity.EvaluationResult{},
		&entity.Knowledgebase{},
		&entity.Chat{},
	)
	t.Cleanup(testutil.ReplaceDBForTest(t, db))

	status := string(entity.StatusValid)
	if err := dao.DB.Create(&entity.Knowledgebase{
		ID:        "kb-1",
		TenantID:  "tenant-1",
		Name:      "kb-1",
		EmbdID:    "bge@default@SiliconFlow",
		CreatedBy: "user-1",
		Status:    &status,
	}).Error; err != nil {
		t.Fatalf("create kb: %v", err)
	}

	svc := service.NewEvaluationService()
	t.Cleanup(svc.Shutdown)
	h := NewEvaluationHandler(svc)

	r := gin.New()
	r.Use(func(c *gin.Context) {
		ctx := permission.WithIdentity(c.Request.Context(), "user-1", "tenant-1")
		c.Request = c.Request.WithContext(ctx)
		c.Next()
	})
	g := r.Group("/api/v1/evaluations")
	g.GET("/datasets", h.ListEvaluationDatasets)
	g.POST("/datasets", h.CreateEvaluationDataset)
	g.GET("/datasets/:dataset_id", h.GetEvaluationDataset)
	g.PUT("/datasets/:dataset_id", h.UpdateEvaluationDataset)
	g.DELETE("/datasets/:dataset_id", h.DeleteEvaluationDataset)
	g.GET("/datasets/:dataset_id/cases", h.ListEvaluationCases)
	g.POST("/datasets/:dataset_id/cases", h.AddEvaluationCase)
	g.POST("/datasets/:dataset_id/cases/import", h.ImportEvaluationCases)
	g.PUT("/datasets/:dataset_id/cases/:case_id", h.UpdateEvaluationCase)
	g.DELETE("/datasets/:dataset_id/cases/:case_id", h.DeleteEvaluationCase)
	g.GET("/datasets/:dataset_id/runs", h.ListEvaluationRuns)
	g.POST("/datasets/:dataset_id/runs", h.StartEvaluationRun)
	g.GET("/runs/:run_id", h.GetEvaluationRun)
	g.POST("/runs/:run_id/cancel", h.CancelEvaluationRun)
	g.DELETE("/runs/:run_id", h.DeleteEvaluationRun)
	g.GET("/runs/:run_id/results", h.GetEvaluationRunResults)
	g.GET("/runs/:run_id/recommendations", h.GetEvaluationRecommendations)
	g.POST("/runs/:run_id/judge", h.JudgeEvaluationRun)
	return r, svc
}

func doEvalRequest(t *testing.T, r *gin.Engine, method, path string, body interface{}) map[string]interface{} {
	t.Helper()
	var buf bytes.Buffer
	if body != nil {
		if err := json.NewEncoder(&buf).Encode(body); err != nil {
			t.Fatalf("encode body: %v", err)
		}
	}
	req := httptest.NewRequest(method, path, &buf)
	req.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("%s %s status = %d, body = %s", method, path, w.Code, w.Body.String())
	}
	var resp map[string]interface{}
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatalf("decode response: %v (%s)", err, w.Body.String())
	}
	return resp
}

func TestEvaluationHandlerDatasetAndCasesFlow(t *testing.T) {
	r, _ := setupEvaluationHandlerTest(t)

	// Empty list returns [] not null.
	listResp := doEvalRequest(t, r, http.MethodGet, "/api/v1/evaluations/datasets", nil)
	if int(listResp["code"].(float64)) != int(common.CodeSuccess) {
		t.Fatalf("list code = %v", listResp)
	}
	data := listResp["data"].(map[string]interface{})
	if datasets, ok := data["datasets"].([]interface{}); !ok || len(datasets) != 0 {
		t.Fatalf("expected empty JSON array for datasets, got %#v", data["datasets"])
	}

	// Create dataset.
	createResp := doEvalRequest(t, r, http.MethodPost, "/api/v1/evaluations/datasets", map[string]interface{}{
		"name":   "Eval DS",
		"kb_ids": []string{"kb-1"},
	})
	if int(createResp["code"].(float64)) != int(common.CodeSuccess) {
		t.Fatalf("create failed: %v", createResp)
	}
	datasetID := createResp["data"].(map[string]interface{})["id"].(string)

	// Import cases with blank/whitespace rows counted as failures.
	importResp := doEvalRequest(t, r, http.MethodPost, "/api/v1/evaluations/datasets/"+datasetID+"/cases/import", map[string]interface{}{
		"cases": []map[string]interface{}{
			{"question": "Q1"},
			{"question": "   "},
			{"question": "Q2"},
		},
	})
	if int(importResp["code"].(float64)) != int(common.CodeSuccess) {
		t.Fatalf("import failed: %v", importResp)
	}
	importData := importResp["data"].(map[string]interface{})
	if importData["success_count"].(float64) != 2 || importData["failure_count"].(float64) != 1 {
		t.Fatalf("unexpected import counts: %v", importData)
	}

	// Paginated cases query.
	casesResp := doEvalRequest(t, r, http.MethodGet, "/api/v1/evaluations/datasets/"+datasetID+"/cases?page=1&page_size=1", nil)
	casesData := casesResp["data"].(map[string]interface{})
	if casesData["total"].(float64) != 2 || len(casesData["cases"].([]interface{})) != 1 {
		t.Fatalf("unexpected paginated cases: %v", casesData)
	}

	addCaseResp := doEvalRequest(t, r, http.MethodPost, "/api/v1/evaluations/datasets/"+datasetID+"/cases", map[string]interface{}{
		"question":           "Original question",
		"reference_answer":   "Original answer",
		"relevant_doc_ids":   []string{"doc-1"},
		"relevant_chunk_ids": []string{"chunk-1"},
		"case_metadata":      map[string]interface{}{"source": "manual"},
	})
	caseID := addCaseResp["data"].(map[string]interface{})["id"].(string)
	updateResp := doEvalRequest(t, r, http.MethodPut, "/api/v1/evaluations/datasets/"+datasetID+"/cases/"+caseID, map[string]interface{}{
		"question":           "Updated question",
		"reference_answer":   "Updated answer",
		"relevant_chunk_ids": []string{"chunk-2"},
	})
	if int(updateResp["code"].(float64)) != int(common.CodeSuccess) {
		t.Fatalf("update case failed: %v", updateResp)
	}
	updatedCasesResp := doEvalRequest(t, r, http.MethodGet, "/api/v1/evaluations/datasets/"+datasetID+"/cases", nil)
	updatedCases := updatedCasesResp["data"].(map[string]interface{})["cases"].([]interface{})
	var updatedCase map[string]interface{}
	for _, rawCase := range updatedCases {
		item := rawCase.(map[string]interface{})
		if item["id"] == caseID {
			updatedCase = item
			break
		}
	}
	if updatedCase == nil ||
		updatedCase["question"] != "Updated question" ||
		updatedCase["reference_answer"] != "Updated answer" ||
		updatedCase["relevant_doc_ids"].([]interface{})[0] != "doc-1" ||
		updatedCase["relevant_chunk_ids"].([]interface{})[0] != "chunk-2" {
		t.Fatalf("unexpected updated case: %#v", updatedCase)
	}
	if updatedCase["case_metadata"].(map[string]interface{})["source"] != "manual" {
		t.Fatalf("case metadata changed during update: %#v", updatedCase["case_metadata"])
	}

	// Updating relevant_doc_ids and case_metadata explicitly persists both fields.
	updateDocsResp := doEvalRequest(t, r, http.MethodPut, "/api/v1/evaluations/datasets/"+datasetID+"/cases/"+caseID, map[string]interface{}{
		"question":         "Updated question",
		"reference_answer": "Updated answer",
		"relevant_doc_ids": []string{"doc-2"},
		"case_metadata":    map[string]interface{}{"source": "log", "difficulty": "hard"},
	})
	if int(updateDocsResp["code"].(float64)) != int(common.CodeSuccess) {
		t.Fatalf("update case doc_ids/metadata failed: %v", updateDocsResp)
	}
	updatedCasesResp = doEvalRequest(t, r, http.MethodGet, "/api/v1/evaluations/datasets/"+datasetID+"/cases", nil)
	updatedCases = updatedCasesResp["data"].(map[string]interface{})["cases"].([]interface{})
	updatedCase = nil
	for _, rawCase := range updatedCases {
		item := rawCase.(map[string]interface{})
		if item["id"] == caseID {
			updatedCase = item
			break
		}
	}
	if updatedCase == nil ||
		updatedCase["relevant_doc_ids"].([]interface{})[0] != "doc-2" ||
		updatedCase["relevant_chunk_ids"].([]interface{})[0] != "chunk-2" ||
		updatedCase["case_metadata"].(map[string]interface{})["difficulty"] != "hard" {
		t.Fatalf("unexpected case after doc/metadata update: %#v", updatedCase)
	}

	// Missing run returns CodeNotFound.
	missingResp := doEvalRequest(t, r, http.MethodGet, "/api/v1/evaluations/runs/does-not-exist", nil)
	if int(missingResp["code"].(float64)) != int(common.CodeNotFound) {
		t.Fatalf("missing run code = %v, want %d", missingResp["code"], common.CodeNotFound)
	}

	// Judge backfill on a missing run returns CodeNotFound.
	judgeResp := doEvalRequest(t, r, http.MethodPost, "/api/v1/evaluations/runs/does-not-exist/judge", map[string]interface{}{})
	if int(judgeResp["code"].(float64)) != int(common.CodeNotFound) {
		t.Fatalf("missing run judge code = %v, want %d", judgeResp["code"], common.CodeNotFound)
	}
}
