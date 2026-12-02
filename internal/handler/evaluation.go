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
	"errors"
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"

	"ragflow/internal/common"
	"ragflow/internal/entity"
	"ragflow/internal/service"
)

// EvaluationHandler serves the /api/v1/evaluations endpoints.
type EvaluationHandler struct {
	evaluationService *service.EvaluationService
}

// NewEvaluationHandler create evaluation handler
func NewEvaluationHandler(evaluationService *service.EvaluationService) *EvaluationHandler {
	return &EvaluationHandler{evaluationService: evaluationService}
}

func respondEvaluationError(c *gin.Context, err error) {
	switch {
	case errors.Is(err, service.ErrEvaluationDatasetNotFound), errors.Is(err, service.ErrEvaluationRunNotFound):
		common.Respond(c, http.StatusOK, common.CodeNotFound, nil, err.Error())
	case errors.Is(err, service.ErrEvaluationArgument):
		common.Respond(c, http.StatusOK, common.CodeArgumentError, nil, err.Error())
	default:
		common.Respond(c, http.StatusOK, common.CodeServerError, nil, err.Error())
	}
}

func evaluationDatasetID(c *gin.Context) (string, bool) {
	datasetID := c.Param("dataset_id")
	if datasetID == "" {
		common.Respond(c, http.StatusOK, common.CodeArgumentError, nil, "dataset_id is required")
		return "", false
	}
	return datasetID, true
}

func hasPaginationQuery(c *gin.Context) bool {
	q := c.Request.URL.Query()
	_, hasPage := q["page"]
	_, hasPageSize := q["page_size"]
	return hasPage || hasPageSize
}

// ListEvaluationDatasets list evaluation datasets
// @Summary List Evaluation Datasets
// @Description Get paginated evaluation datasets for the current tenant
// @Tags evaluation
// @Produce json
// @Param page query int false "page number"
// @Param page_size query int false "items per page"
// @Param keywords query string false "dataset name or description"
// @Router /api/v1/evaluations/datasets [get]
func (h *EvaluationHandler) ListEvaluationDatasets(c *gin.Context) {
	page, pageSize, err := common.ParsePagination(c.Request.URL.Query())
	if err != nil {
		common.RespondError(c, common.CodeArgumentError, err.Error())
		return
	}
	ctx := c.Request.Context()
	total, datasets, err := h.evaluationService.ListDatasets(ctx, page, pageSize, c.Query("keywords"))
	if err != nil {
		respondEvaluationError(c, err)
		return
	}
	common.RespondSuccess(c, gin.H{"total": total, "datasets": datasets}, "success")
}

type createEvaluationDatasetRequest struct {
	Name        string   `json:"name"`
	Description string   `json:"description"`
	KbIDs       []string `json:"kb_ids"`
}

// CreateEvaluationDataset create an evaluation dataset
// @Summary Create Evaluation Dataset
// @Description Create an evaluation dataset bound to knowledge bases
// @Tags evaluation
// @Accept json
// @Produce json
// @Param request body createEvaluationDatasetRequest true "dataset creation parameters"
// @Router /api/v1/evaluations/datasets [post]
func (h *EvaluationHandler) CreateEvaluationDataset(c *gin.Context) {
	var req createEvaluationDatasetRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		common.Respond(c, http.StatusOK, common.CodeArgumentError, nil, "Invalid request body: "+err.Error())
		return
	}
	ctx := c.Request.Context()
	datasetID, err := h.evaluationService.CreateDataset(ctx, req.Name, req.Description, req.KbIDs)
	if err != nil {
		respondEvaluationError(c, err)
		return
	}
	common.RespondSuccess(c, gin.H{"id": datasetID}, "success")
}

// GetEvaluationDataset get an evaluation dataset
// @Summary Get Evaluation Dataset
// @Description Get one evaluation dataset owned by the current tenant
// @Tags evaluation
// @Produce json
// @Param dataset_id path string true "evaluation dataset id"
// @Router /api/v1/evaluations/datasets/{dataset_id} [get]
func (h *EvaluationHandler) GetEvaluationDataset(c *gin.Context) {
	datasetID, ok := evaluationDatasetID(c)
	if !ok {
		return
	}
	ctx := c.Request.Context()
	dataset, err := h.evaluationService.GetDataset(ctx, datasetID)
	if err != nil {
		respondEvaluationError(c, err)
		return
	}
	common.RespondSuccess(c, dataset, "success")
}

type updateEvaluationDatasetRequest struct {
	Name        *string  `json:"name,omitempty"`
	Description *string  `json:"description,omitempty"`
	KbIDs       []string `json:"kb_ids,omitempty"`
}

// UpdateEvaluationDataset update an evaluation dataset
// @Summary Update Evaluation Dataset
// @Description Update name, description, or knowledge base bindings
// @Tags evaluation
// @Accept json
// @Produce json
// @Param dataset_id path string true "evaluation dataset id"
// @Router /api/v1/evaluations/datasets/{dataset_id} [put]
func (h *EvaluationHandler) UpdateEvaluationDataset(c *gin.Context) {
	datasetID, ok := evaluationDatasetID(c)
	if !ok {
		return
	}
	var req updateEvaluationDatasetRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		common.Respond(c, http.StatusOK, common.CodeArgumentError, nil, "Invalid request body: "+err.Error())
		return
	}
	ctx := c.Request.Context()
	dataset, err := h.evaluationService.UpdateDataset(ctx, datasetID, req.Name, req.Description, req.KbIDs)
	if err != nil {
		respondEvaluationError(c, err)
		return
	}
	common.RespondSuccess(c, dataset, "success")
}

// DeleteEvaluationDataset soft-delete an evaluation dataset
// @Summary Delete Evaluation Dataset
// @Description Soft-delete an evaluation dataset
// @Tags evaluation
// @Produce json
// @Param dataset_id path string true "evaluation dataset id"
// @Router /api/v1/evaluations/datasets/{dataset_id} [delete]
func (h *EvaluationHandler) DeleteEvaluationDataset(c *gin.Context) {
	datasetID, ok := evaluationDatasetID(c)
	if !ok {
		return
	}
	ctx := c.Request.Context()
	if err := h.evaluationService.DeleteDataset(ctx, datasetID); err != nil {
		respondEvaluationError(c, err)
		return
	}
	common.RespondSuccess(c, nil, "success")
}

// ListEvaluationCases list test cases of an evaluation dataset
// @Summary List Evaluation Cases
// @Description Get test cases for one evaluation dataset (optionally paginated)
// @Tags evaluation
// @Produce json
// @Param dataset_id path string true "evaluation dataset id"
// @Param page query int false "page number"
// @Param page_size query int false "items per page"
// @Router /api/v1/evaluations/datasets/{dataset_id}/cases [get]
func (h *EvaluationHandler) ListEvaluationCases(c *gin.Context) {
	datasetID, ok := evaluationDatasetID(c)
	if !ok {
		return
	}
	ctx := c.Request.Context()
	if hasPaginationQuery(c) {
		page, pageSize, err := common.ParsePagination(c.Request.URL.Query())
		if err != nil {
			common.RespondError(c, common.CodeArgumentError, err.Error())
			return
		}
		total, cases, err := h.evaluationService.ListCasesPaginated(ctx, datasetID, page, pageSize)
		if err != nil {
			respondEvaluationError(c, err)
			return
		}
		common.RespondSuccess(c, gin.H{"cases": cases, "total": total}, "success")
		return
	}
	cases, err := h.evaluationService.ListCases(ctx, datasetID)
	if err != nil {
		respondEvaluationError(c, err)
		return
	}
	common.RespondSuccess(c, gin.H{"cases": cases, "total": len(cases)}, "success")
}

type evaluationCaseRequest struct {
	Question         string         `json:"question"`
	ReferenceAnswer  *string        `json:"reference_answer,omitempty"`
	RelevantDocIDs   []string       `json:"relevant_doc_ids,omitempty"`
	RelevantChunkIDs []string       `json:"relevant_chunk_ids,omitempty"`
	CaseMetadata     entity.JSONMap `json:"case_metadata,omitempty"`
	MetadataAlias    entity.JSONMap `json:"metadata,omitempty"`
}

// AddEvaluationCase add one test case
// @Summary Add Evaluation Case
// @Description Add a test case to an evaluation dataset
// @Tags evaluation
// @Accept json
// @Produce json
// @Param dataset_id path string true "evaluation dataset id"
// @Router /api/v1/evaluations/datasets/{dataset_id}/cases [post]
func (h *EvaluationHandler) AddEvaluationCase(c *gin.Context) {
	datasetID, ok := evaluationDatasetID(c)
	if !ok {
		return
	}
	var req evaluationCaseRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		common.Respond(c, http.StatusOK, common.CodeArgumentError, nil, "Invalid request body: "+err.Error())
		return
	}
	metadata := req.CaseMetadata
	if metadata == nil {
		metadata = req.MetadataAlias
	}
	ctx := c.Request.Context()
	caseID, err := h.evaluationService.AddCase(ctx, datasetID, req.Question, req.ReferenceAnswer, req.RelevantDocIDs, req.RelevantChunkIDs, metadata)
	if err != nil {
		respondEvaluationError(c, err)
		return
	}
	common.RespondSuccess(c, gin.H{"id": caseID}, "success")
}

type updateEvaluationCaseRequest struct {
	Question         string          `json:"question"`
	ReferenceAnswer  *string         `json:"reference_answer,omitempty"`
	RelevantDocIDs   *[]string       `json:"relevant_doc_ids,omitempty"`
	RelevantChunkIDs *[]string       `json:"relevant_chunk_ids,omitempty"`
	CaseMetadata     *entity.JSONMap `json:"case_metadata,omitempty"`
	MetadataAlias    *entity.JSONMap `json:"metadata,omitempty"`
}

// UpdateEvaluationCase updates one test case in an evaluation dataset.
// @Summary Update Evaluation Case
// @Description Update a test case in an evaluation dataset
// @Tags evaluation
// @Accept json
// @Produce json
// @Param dataset_id path string true "evaluation dataset id"
// @Param case_id path string true "evaluation case id"
// @Router /api/v1/evaluations/datasets/{dataset_id}/cases/{case_id} [put]
func (h *EvaluationHandler) UpdateEvaluationCase(c *gin.Context) {
	datasetID, ok := evaluationDatasetID(c)
	if !ok {
		return
	}
	caseID := c.Param("case_id")
	if caseID == "" {
		common.Respond(c, http.StatusOK, common.CodeArgumentError, nil, "case_id is required")
		return
	}
	var req updateEvaluationCaseRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		common.Respond(c, http.StatusOK, common.CodeArgumentError, nil, "Invalid request body: "+err.Error())
		return
	}
	metadata := req.CaseMetadata
	if metadata == nil {
		metadata = req.MetadataAlias
	}
	ctx := c.Request.Context()
	update := service.EvaluationCaseUpdate{
		Question:         req.Question,
		ReferenceAnswer:  req.ReferenceAnswer,
		RelevantDocIDs:   req.RelevantDocIDs,
		RelevantChunkIDs: req.RelevantChunkIDs,
		CaseMetadata:     metadata,
	}
	if err := h.evaluationService.UpdateCase(ctx, datasetID, caseID, update); err != nil {
		respondEvaluationError(c, err)
		return
	}
	common.RespondSuccess(c, nil, "success")
}

type importEvaluationCasesRequest struct {
	Cases []evaluationCaseRequest `json:"cases"`
}

// ImportEvaluationCases bulk-import test cases
// @Summary Import Evaluation Cases
// @Description Import a list of test cases into an evaluation dataset
// @Tags evaluation
// @Accept json
// @Produce json
// @Param dataset_id path string true "evaluation dataset id"
// @Router /api/v1/evaluations/datasets/{dataset_id}/cases/import [post]
func (h *EvaluationHandler) ImportEvaluationCases(c *gin.Context) {
	datasetID, ok := evaluationDatasetID(c)
	if !ok {
		return
	}
	var req importEvaluationCasesRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		common.Respond(c, http.StatusOK, common.CodeArgumentError, nil, "Invalid request body: "+err.Error())
		return
	}
	ctx := c.Request.Context()
	normalized := make([]service.EvaluationImportCase, 0, len(req.Cases))
	for _, item := range req.Cases {
		metadata := item.CaseMetadata
		if metadata == nil {
			metadata = item.MetadataAlias
		}
		normalized = append(normalized, service.EvaluationImportCase{
			Question:         item.Question,
			ReferenceAnswer:  item.ReferenceAnswer,
			RelevantDocIDs:   item.RelevantDocIDs,
			RelevantChunkIDs: item.RelevantChunkIDs,
			CaseMetadata:     metadata,
		})
	}
	successCount, failureCount, err := h.evaluationService.ImportCases(ctx, datasetID, normalized)
	if err != nil {
		respondEvaluationError(c, err)
		return
	}
	common.RespondSuccess(c, gin.H{"success_count": successCount, "failure_count": failureCount}, "success")
}

// DeleteEvaluationCase delete one test case
// @Summary Delete Evaluation Case
// @Description Delete a test case from an evaluation dataset
// @Tags evaluation
// @Produce json
// @Param dataset_id path string true "evaluation dataset id"
// @Param case_id path string true "evaluation case id"
// @Router /api/v1/evaluations/datasets/{dataset_id}/cases/{case_id} [delete]
func (h *EvaluationHandler) DeleteEvaluationCase(c *gin.Context) {
	datasetID, ok := evaluationDatasetID(c)
	if !ok {
		return
	}
	caseID := c.Param("case_id")
	if caseID == "" {
		common.Respond(c, http.StatusOK, common.CodeArgumentError, nil, "case_id is required")
		return
	}
	ctx := c.Request.Context()
	if err := h.evaluationService.DeleteCase(ctx, datasetID, caseID); err != nil {
		respondEvaluationError(c, err)
		return
	}
	common.RespondSuccess(c, nil, "success")
}

// ResolveEvaluationReferences resolve ground-truth ids into readable names and previews
// @Summary Resolve Evaluation References
// @Description Map relevant document and chunk ids of a dataset to document names and chunk content previews
// @Tags evaluation
// @Produce json
// @Param dataset_id path string true "evaluation dataset id"
// @Param doc_ids query string false "comma-separated document ids"
// @Param chunk_ids query string false "comma-separated chunk ids"
// @Router /api/v1/evaluations/datasets/{dataset_id}/references [get]
func (h *EvaluationHandler) ResolveEvaluationReferences(c *gin.Context) {
	datasetID, ok := evaluationDatasetID(c)
	if !ok {
		return
	}
	docIDs := queryStringList(c, "doc_ids")
	chunkIDs := queryStringList(c, "chunk_ids")
	ctx := c.Request.Context()
	refs, err := h.evaluationService.ResolveReferences(ctx, datasetID, docIDs, chunkIDs)
	if err != nil {
		respondEvaluationError(c, err)
		return
	}
	common.RespondSuccess(c, refs, "success")
}

// ListEvaluationRuns list runs of an evaluation dataset
// @Summary List Evaluation Runs
// @Description Get evaluation runs for one dataset, newest first (optionally paginated)
// @Tags evaluation
// @Produce json
// @Param dataset_id path string true "evaluation dataset id"
// @Param page query int false "page number"
// @Param page_size query int false "items per page"
// @Router /api/v1/evaluations/datasets/{dataset_id}/runs [get]
func (h *EvaluationHandler) ListEvaluationRuns(c *gin.Context) {
	datasetID, ok := evaluationDatasetID(c)
	if !ok {
		return
	}
	ctx := c.Request.Context()
	if hasPaginationQuery(c) {
		page, pageSize, err := common.ParsePagination(c.Request.URL.Query())
		if err != nil {
			common.RespondError(c, common.CodeArgumentError, err.Error())
			return
		}
		total, runs, err := h.evaluationService.ListRunsPaginated(ctx, datasetID, page, pageSize)
		if err != nil {
			respondEvaluationError(c, err)
			return
		}
		common.RespondSuccess(c, gin.H{"runs": runs, "total": total}, "success")
		return
	}
	runs, err := h.evaluationService.ListRuns(ctx, datasetID)
	if err != nil {
		respondEvaluationError(c, err)
		return
	}
	common.RespondSuccess(c, gin.H{"runs": runs, "total": len(runs)}, "success")
}

type startEvaluationRunRequest struct {
	DialogID    string `json:"dialog_id"`
	Name        string `json:"name"`
	EnableJudge bool   `json:"enable_judge,omitempty"`
	JudgeModel  string `json:"judge_model,omitempty"`
}

// StartEvaluationRun start a new evaluation run
// @Summary Start Evaluation Run
// @Description Run all test cases of a dataset against a chat assistant in the background
// @Tags evaluation
// @Accept json
// @Produce json
// @Param dataset_id path string true "evaluation dataset id"
// @Param request body startEvaluationRunRequest true "run parameters"
// @Router /api/v1/evaluations/datasets/{dataset_id}/runs [post]
func (h *EvaluationHandler) StartEvaluationRun(c *gin.Context) {
	datasetID, ok := evaluationDatasetID(c)
	if !ok {
		return
	}
	var req startEvaluationRunRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		common.Respond(c, http.StatusOK, common.CodeArgumentError, nil, "Invalid request body: "+err.Error())
		return
	}
	ctx := c.Request.Context()
	var judge *service.EvaluationJudgeOptions
	if req.EnableJudge || strings.TrimSpace(req.JudgeModel) != "" {
		judge = &service.EvaluationJudgeOptions{Enabled: true, Model: strings.TrimSpace(req.JudgeModel)}
	}
	runID, err := h.evaluationService.StartRun(ctx, datasetID, req.DialogID, req.Name, judge)
	if err != nil {
		respondEvaluationError(c, err)
		return
	}
	common.RespondSuccess(c, gin.H{"id": runID}, "success")
}

func evaluationRunID(c *gin.Context) (string, bool) {
	runID := c.Param("run_id")
	if runID == "" {
		common.Respond(c, http.StatusOK, common.CodeArgumentError, nil, "run_id is required")
		return "", false
	}
	return runID, true
}

// GetEvaluationRun get one evaluation run
// @Summary Get Evaluation Run
// @Description Get an evaluation run with its status and metric summary
// @Tags evaluation
// @Produce json
// @Param run_id path string true "evaluation run id"
// @Router /api/v1/evaluations/runs/{run_id} [get]
func (h *EvaluationHandler) GetEvaluationRun(c *gin.Context) {
	runID, ok := evaluationRunID(c)
	if !ok {
		return
	}
	ctx := c.Request.Context()
	run, err := h.evaluationService.GetRun(ctx, runID)
	if err != nil {
		respondEvaluationError(c, err)
		return
	}
	common.RespondSuccess(c, run, "success")
}

// CancelEvaluationRun cancel an active evaluation run
// @Summary Cancel Evaluation Run
// @Description Cancel a pending or running evaluation run
// @Tags evaluation
// @Produce json
// @Param run_id path string true "evaluation run id"
// @Router /api/v1/evaluations/runs/{run_id}/cancel [post]
func (h *EvaluationHandler) CancelEvaluationRun(c *gin.Context) {
	runID, ok := evaluationRunID(c)
	if !ok {
		return
	}
	ctx := c.Request.Context()
	if err := h.evaluationService.CancelRun(ctx, runID); err != nil {
		respondEvaluationError(c, err)
		return
	}
	common.RespondSuccess(c, nil, "success")
}

// DeleteEvaluationRun delete one evaluation run and its results
// @Summary Delete Evaluation Run
// @Description Delete an evaluation run and all of its stored results
// @Tags evaluation
// @Produce json
// @Param run_id path string true "evaluation run id"
// @Router /api/v1/evaluations/runs/{run_id} [delete]
func (h *EvaluationHandler) DeleteEvaluationRun(c *gin.Context) {
	runID, ok := evaluationRunID(c)
	if !ok {
		return
	}
	ctx := c.Request.Context()
	if err := h.evaluationService.DeleteRun(ctx, runID); err != nil {
		respondEvaluationError(c, err)
		return
	}
	common.RespondSuccess(c, nil, "success")
}

// GetEvaluationRunResults get per-case results of a run
// @Summary Get Evaluation Run Results
// @Description Get the run and stored per-case results (optionally paginated)
// @Tags evaluation
// @Produce json
// @Param run_id path string true "evaluation run id"
// @Param page query int false "page number"
// @Param page_size query int false "items per page"
// @Router /api/v1/evaluations/runs/{run_id}/results [get]
func (h *EvaluationHandler) GetEvaluationRunResults(c *gin.Context) {
	runID, ok := evaluationRunID(c)
	if !ok {
		return
	}
	ctx := c.Request.Context()
	run, err := h.evaluationService.GetRun(ctx, runID)
	if err != nil {
		respondEvaluationError(c, err)
		return
	}
	if hasPaginationQuery(c) {
		page, pageSize, err := common.ParsePagination(c.Request.URL.Query())
		if err != nil {
			common.RespondError(c, common.CodeArgumentError, err.Error())
			return
		}
		total, results, err := h.evaluationService.ListRunResultsPaginated(ctx, runID, page, pageSize)
		if err != nil {
			respondEvaluationError(c, err)
			return
		}
		common.RespondSuccess(c, gin.H{"run": run, "results": results, "total": total}, "success")
		return
	}
	results, err := h.evaluationService.ListRunResults(ctx, runID)
	if err != nil {
		respondEvaluationError(c, err)
		return
	}
	common.RespondSuccess(c, gin.H{"run": run, "results": results, "total": len(results)}, "success")
}

// GetEvaluationRecommendations get configuration recommendations for a run
// @Summary Get Evaluation Recommendations
// @Description Derive configuration recommendations from a run's metric summary
// @Tags evaluation
// @Produce json
// @Param run_id path string true "evaluation run id"
// @Router /api/v1/evaluations/runs/{run_id}/recommendations [get]
func (h *EvaluationHandler) GetEvaluationRecommendations(c *gin.Context) {
	runID, ok := evaluationRunID(c)
	if !ok {
		return
	}
	ctx := c.Request.Context()
	recommendations, err := h.evaluationService.GetRecommendations(ctx, runID)
	if err != nil {
		respondEvaluationError(c, err)
		return
	}
	if recommendations == nil {
		recommendations = []service.EvaluationRecommendation{}
	}
	common.RespondSuccess(c, gin.H{"recommendations": recommendations}, "success")
}

// JudgeEvaluationRun backfills LLM-judge metrics for a finished run
// @Summary Judge Evaluation Run
// @Description Compute faithfulness and answer relevancy for stored results of a finished run without re-running retrieval or generation
// @Tags evaluation
// @Accept json
// @Produce json
// @Param run_id path string true "evaluation run id"
// @Param request body service.EvaluationJudgeInput false "judge options"
// @Router /api/v1/evaluations/runs/{run_id}/judge [post]
func (h *EvaluationHandler) JudgeEvaluationRun(c *gin.Context) {
	runID, ok := evaluationRunID(c)
	if !ok {
		return
	}
	var req service.EvaluationJudgeInput
	if c.Request.ContentLength > 0 {
		if err := c.ShouldBindJSON(&req); err != nil {
			common.Respond(c, http.StatusOK, common.CodeArgumentError, nil, "Invalid request body: "+err.Error())
			return
		}
	}
	ctx := c.Request.Context()
	run, judged, err := h.evaluationService.JudgeRun(ctx, runID, req)
	if err != nil {
		respondEvaluationError(c, err)
		return
	}
	common.RespondSuccess(c, gin.H{"run": run, "judged": judged}, "success")
}
