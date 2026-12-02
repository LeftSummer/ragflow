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
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"go.uber.org/zap"
	"gorm.io/gorm"

	"ragflow/internal/common"
	"ragflow/internal/dao"
	"ragflow/internal/engine"
	"ragflow/internal/engine/types"
	"ragflow/internal/entity"
	"ragflow/internal/permission"
)

// Evaluation dataset status values, mirroring StatusEnum.
const (
	evaluationStatusValid   int64 = 1
	evaluationStatusInvalid int64 = 0

	maxEvaluationNameLength  = 255
	maxEvaluationImportBatch = 1000
	defaultEvaluationWorkers = 4
	defaultCaseTimeout       = 5 * time.Minute
	defaultHeartbeatInterval = 30 * time.Second

	// DefaultEvaluationRunStaleAfter is the inactivity threshold after which a
	// RUNNING evaluation with no heartbeat update is considered orphaned.
	DefaultEvaluationRunStaleAfter = 5 * time.Minute
)

var (
	// ErrEvaluationDatasetNotFound is returned when an evaluation dataset is
	// missing, deleted, or owned by another tenant.
	ErrEvaluationDatasetNotFound = errors.New("evaluation dataset not found")
	// ErrEvaluationRunNotFound is returned when an evaluation run is missing
	// or its dataset is not visible to the caller.
	ErrEvaluationRunNotFound = errors.New("evaluation run not found")
	// ErrEvaluationArgument is returned for caller-supplied validation failures.
	ErrEvaluationArgument = errors.New("evaluation argument error")
)

// evaluationChatRunner is the pipeline seam the evaluation executor drives.
// *ChatPipelineService is the production implementation.
type evaluationChatRunner interface {
	AsyncChat(ctx context.Context, chat *entity.Chat, messages []map[string]interface{}, stream bool, kwargs map[string]interface{}) (<-chan AsyncChatResult, error)
}

// EvaluationService manages evaluation datasets, cases, runs, and results.
type EvaluationService struct {
	chatDAO           *dao.ChatSessionDAO
	pipeline          evaluationChatRunner
	judge             evaluationJudgeRunner
	// docEngine, when set, overrides the global engine returned by engine.Get()
	// for reference resolution. Tests inject a fake here; production leaves it nil.
	docEngine engine.DocEngine
	instanceID        string
	caseTimeout       time.Duration
	heartbeatInterval time.Duration
	sem               chan struct{}
	lifecycleCtx      context.Context
	lifecycleCancel   context.CancelFunc
	wg                sync.WaitGroup
	activeRuns        sync.Map // runID -> context.CancelFunc
}

// NewEvaluationService creates the evaluation service with the production chat pipeline.
func NewEvaluationService() *EvaluationService {
	svc := newEvaluationServiceWithRunner(NewChatPipelineService())
	svc.judge = newProductionEvaluationJudge()
	return svc
}

func newEvaluationServiceWithRunner(runner evaluationChatRunner) *EvaluationService {
	ctx, cancel := context.WithCancel(context.Background())
	return &EvaluationService{
		chatDAO:           dao.NewChatSessionDAO(),
		pipeline:          runner,
		instanceID:        common.GenerateUUID(),
		caseTimeout:       defaultCaseTimeout,
		heartbeatInterval: defaultHeartbeatInterval,
		sem:               make(chan struct{}, defaultEvaluationWorkers),
		lifecycleCtx:      ctx,
		lifecycleCancel:   cancel,
	}
}

// Shutdown cancels in-flight evaluation runs and waits for background workers to exit.
func (s *EvaluationService) Shutdown() {
	if s.lifecycleCancel != nil {
		s.lifecycleCancel()
	}
	s.wg.Wait()
}

// EvaluationImportCase is one row of a bulk case import.
type EvaluationImportCase struct {
	Question         string         `json:"question"`
	ReferenceAnswer  *string        `json:"reference_answer,omitempty"`
	RelevantDocIDs   []string       `json:"relevant_doc_ids,omitempty"`
	RelevantChunkIDs []string       `json:"relevant_chunk_ids,omitempty"`
	CaseMetadata     entity.JSONMap `json:"case_metadata,omitempty"`
}

func evaluationIdentity(ctx context.Context) (userID, tenantID string) {
	userID = permission.UserIDFromContext(ctx)
	tenantID = permission.TenantIDFromContext(ctx)
	if tenantID == "" {
		tenantID = userID
	}
	return userID, tenantID
}

func toJSONSlice(values []string) entity.JSONSlice {
	if values == nil {
		return nil
	}
	out := make(entity.JSONSlice, 0, len(values))
	for _, value := range values {
		out = append(out, value)
	}
	return out
}

func fromJSONSlice(values entity.JSONSlice) []string {
	if values == nil {
		return nil
	}
	out := make([]string, 0, len(values))
	for _, value := range values {
		if str, ok := value.(string); ok {
			out = append(out, str)
		}
	}
	return out
}

func escapeEvaluationLike(input string) string {
	replacer := strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`)
	return replacer.Replace(input)
}

func validateEvaluationName(name string) (string, error) {
	trimmed := strings.TrimSpace(name)
	if trimmed == "" {
		return "", fmt.Errorf("%w: name is required", ErrEvaluationArgument)
	}
	if utf8.RuneCountInString(trimmed) > maxEvaluationNameLength {
		return "", fmt.Errorf("%w: name must be at most %d characters", ErrEvaluationArgument, maxEvaluationNameLength)
	}
	return trimmed, nil
}

// ListDatasets returns paginated valid evaluation datasets owned by the active tenant.
func (s *EvaluationService) ListDatasets(ctx context.Context, page, pageSize int, keywords string) (int64, []entity.EvaluationDataset, error) {
	_, tenantID := evaluationIdentity(ctx)
	scope := dao.DB.WithContext(ctx).Model(&entity.EvaluationDataset{}).
		Where("tenant_id = ? AND status = ?", tenantID, evaluationStatusValid)
	if keywords = strings.TrimSpace(keywords); keywords != "" {
		pattern := "%" + escapeEvaluationLike(keywords) + "%"
		scope = scope.Where(`(name LIKE ? ESCAPE '\' OR description LIKE ? ESCAPE '\')`, pattern, pattern)
	}
	var total int64
	if err := scope.Count(&total).Error; err != nil {
		return 0, nil, err
	}
	datasets := make([]entity.EvaluationDataset, 0)
	err := scope.Order("create_time DESC").
		Offset((page - 1) * pageSize).Limit(pageSize).
		Find(&datasets).Error
	if err != nil {
		return 0, nil, err
	}
	return total, datasets, nil
}

// validateEvaluationKBIDs ensures every knowledge base exists in the active tenant.
func (s *EvaluationService) validateEvaluationKBIDs(ctx context.Context, kbIDs []string) error {
	if len(kbIDs) == 0 {
		return fmt.Errorf("%w: kb_ids cannot be empty", ErrEvaluationArgument)
	}
	_, tenantID := evaluationIdentity(ctx)
	for _, kbID := range kbIDs {
		var kb entity.Knowledgebase
		err := dao.DB.WithContext(ctx).Where("id = ?", kbID).Take(&kb).Error
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return fmt.Errorf("%w: invalid or inaccessible knowledge base ids", ErrEvaluationArgument)
		}
		if err != nil {
			return err
		}
		valid := kb.Status == nil || *kb.Status == string(entity.StatusValid)
		if kb.TenantID != tenantID || !valid {
			return fmt.Errorf("%w: invalid or inaccessible knowledge base ids", ErrEvaluationArgument)
		}
	}
	return nil
}

// CreateDataset stores a new evaluation dataset and returns its ID.
func (s *EvaluationService) CreateDataset(ctx context.Context, name, description string, kbIDs []string) (string, error) {
	userID, tenantID := evaluationIdentity(ctx)
	validatedName, err := validateEvaluationName(name)
	if err != nil {
		return "", err
	}
	if err := s.validateEvaluationKBIDs(ctx, kbIDs); err != nil {
		return "", err
	}
	datasetID := common.GenerateUUID()
	dataset := &entity.EvaluationDataset{
		ID:        datasetID,
		UserID:    userID,
		TenantID:  tenantID,
		Name:      validatedName,
		KbIDs:     toJSONSlice(kbIDs),
		CreatedBy: userID,
		Status:    evaluationStatusValid,
	}
	if description != "" {
		dataset.Description = &description
	}
	if err := dao.DB.WithContext(ctx).Create(dataset).Error; err != nil {
		return "", err
	}
	return datasetID, nil
}

// GetDataset returns a tenant-visible evaluation dataset.
func (s *EvaluationService) GetDataset(ctx context.Context, datasetID string) (*entity.EvaluationDataset, error) {
	_, tenantID := evaluationIdentity(ctx)
	var dataset entity.EvaluationDataset
	err := dao.DB.WithContext(ctx).
		Where("id = ? AND tenant_id = ? AND status = ?", datasetID, tenantID, evaluationStatusValid).
		Take(&dataset).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, ErrEvaluationDatasetNotFound
	}
	if err != nil {
		return nil, err
	}
	return &dataset, nil
}

// UpdateDataset applies the provided fields to an evaluation dataset.
func (s *EvaluationService) UpdateDataset(ctx context.Context, datasetID string, name, description *string, kbIDs []string) (*entity.EvaluationDataset, error) {
	if _, err := s.GetDataset(ctx, datasetID); err != nil {
		return nil, err
	}
	updates := map[string]interface{}{"update_time": time.Now().UnixMilli()}
	if name != nil {
		validatedName, err := validateEvaluationName(*name)
		if err != nil {
			return nil, err
		}
		updates["name"] = validatedName
	}
	if description != nil {
		updates["description"] = *description
	}
	if kbIDs != nil {
		if err := s.validateEvaluationKBIDs(ctx, kbIDs); err != nil {
			return nil, err
		}
		updates["kb_ids"] = toJSONSlice(kbIDs)
	}
	if len(updates) == 1 {
		return nil, fmt.Errorf("%w: no fields to update", ErrEvaluationArgument)
	}
	if err := dao.DB.WithContext(ctx).Model(&entity.EvaluationDataset{}).
		Where("id = ?", datasetID).Updates(updates).Error; err != nil {
		return nil, err
	}
	return s.GetDataset(ctx, datasetID)
}

// DeleteDataset soft-deletes an evaluation dataset and cancels any in-flight runs on this instance.
func (s *EvaluationService) DeleteDataset(ctx context.Context, datasetID string) error {
	if _, err := s.GetDataset(ctx, datasetID); err != nil {
		return err
	}
	var runningIDs []string
	_ = dao.DB.WithContext(ctx).Model(&entity.EvaluationRun{}).
		Where("dataset_id = ? AND status IN ?", datasetID, []string{entity.EvaluationRunStatusPending, entity.EvaluationRunStatusRunning}).
		Pluck("id", &runningIDs).Error
	for _, runID := range runningIDs {
		if cancel, ok := s.activeRuns.Load(runID); ok {
			cancel.(context.CancelFunc)()
		}
	}
	return dao.DB.WithContext(ctx).Model(&entity.EvaluationDataset{}).
		Where("id = ?", datasetID).
		Updates(map[string]interface{}{
			"status":      evaluationStatusInvalid,
			"update_time": time.Now().UnixMilli(),
		}).Error
}

// ListCases returns test cases of a tenant-visible dataset in creation order.
func (s *EvaluationService) ListCases(ctx context.Context, datasetID string) ([]entity.EvaluationCase, error) {
	if _, err := s.GetDataset(ctx, datasetID); err != nil {
		return nil, err
	}
	cases := make([]entity.EvaluationCase, 0)
	err := dao.DB.WithContext(ctx).
		Where("dataset_id = ?", datasetID).
		Order("create_time ASC").
		Find(&cases).Error
	return cases, err
}

// ListCasesPaginated returns paginated test cases of a tenant-visible dataset.
func (s *EvaluationService) ListCasesPaginated(ctx context.Context, datasetID string, page, pageSize int) (int64, []entity.EvaluationCase, error) {
	if _, err := s.GetDataset(ctx, datasetID); err != nil {
		return 0, nil, err
	}
	scope := dao.DB.WithContext(ctx).Model(&entity.EvaluationCase{}).Where("dataset_id = ?", datasetID)
	var total int64
	if err := scope.Count(&total).Error; err != nil {
		return 0, nil, err
	}
	cases := make([]entity.EvaluationCase, 0)
	err := scope.Order("create_time ASC").
		Offset((page - 1) * pageSize).Limit(pageSize).
		Find(&cases).Error
	return total, cases, err
}

// AddCase stores one test case and returns its ID.
func (s *EvaluationService) AddCase(ctx context.Context, datasetID, question string, referenceAnswer *string, relevantDocIDs, relevantChunkIDs []string, metadata entity.JSONMap) (string, error) {
	if _, err := s.GetDataset(ctx, datasetID); err != nil {
		return "", err
	}
	trimmedQuestion := strings.TrimSpace(question)
	if trimmedQuestion == "" {
		return "", fmt.Errorf("%w: question is required", ErrEvaluationArgument)
	}
	caseID := common.GenerateUUID()
	record := &entity.EvaluationCase{
		ID:               caseID,
		DatasetID:        datasetID,
		Question:         trimmedQuestion,
		ReferenceAnswer:  referenceAnswer,
		RelevantDocIDs:   toJSONSlice(relevantDocIDs),
		RelevantChunkIDs: toJSONSlice(relevantChunkIDs),
		Metadata:         metadata,
	}
	if err := dao.DB.WithContext(ctx).Create(record).Error; err != nil {
		return "", err
	}
	return caseID, nil
}

// EvaluationCaseUpdate holds the fields to update on a test case.
// Nil pointer fields preserve the existing stored value; non-nil empty slices
// or maps explicitly clear the corresponding column.
type EvaluationCaseUpdate struct {
	Question         string
	ReferenceAnswer  *string
	RelevantDocIDs   *[]string
	RelevantChunkIDs *[]string
	CaseMetadata     *entity.JSONMap
}

// UpdateCase updates the editable fields of one test case in a tenant-visible dataset.
func (s *EvaluationService) UpdateCase(ctx context.Context, datasetID, caseID string, input EvaluationCaseUpdate) error {
	if _, err := s.GetDataset(ctx, datasetID); err != nil {
		return err
	}
	trimmedQuestion := strings.TrimSpace(input.Question)
	if trimmedQuestion == "" {
		return fmt.Errorf("%w: question is required", ErrEvaluationArgument)
	}
	updates := map[string]interface{}{
		"question":         trimmedQuestion,
		"reference_answer": input.ReferenceAnswer,
	}
	if input.RelevantDocIDs != nil {
		if len(*input.RelevantDocIDs) == 0 {
			updates["relevant_doc_ids"] = nil
		} else {
			updates["relevant_doc_ids"] = toJSONSlice(*input.RelevantDocIDs)
		}
	}
	if input.RelevantChunkIDs != nil {
		if len(*input.RelevantChunkIDs) == 0 {
			updates["relevant_chunk_ids"] = nil
		} else {
			updates["relevant_chunk_ids"] = toJSONSlice(*input.RelevantChunkIDs)
		}
	}
	if input.CaseMetadata != nil {
		if len(*input.CaseMetadata) == 0 {
			updates["metadata"] = nil
		} else {
			updates["metadata"] = *input.CaseMetadata
		}
	}
	scope := dao.DB.WithContext(ctx).Model(&entity.EvaluationCase{}).
		Where("dataset_id = ? AND id = ?", datasetID, caseID)
	result := scope.Updates(updates)
	if result.Error != nil {
		return result.Error
	}
	if result.RowsAffected == 0 {
		var count int64
		if err := dao.DB.WithContext(ctx).Model(&entity.EvaluationCase{}).
			Where("dataset_id = ? AND id = ?", datasetID, caseID).
			Count(&count).Error; err != nil {
			return err
		}
		if count == 0 {
			return fmt.Errorf("%w: test case not found", ErrEvaluationArgument)
		}
	}
	return nil
}

// ImportCases bulk-stores test cases and reports the per-row outcome.
func (s *EvaluationService) ImportCases(ctx context.Context, datasetID string, cases []EvaluationImportCase) (int, int, error) {
	if _, err := s.GetDataset(ctx, datasetID); err != nil {
		return 0, 0, err
	}
	if len(cases) == 0 {
		return 0, 0, nil
	}
	if len(cases) > maxEvaluationImportBatch {
		return 0, len(cases), fmt.Errorf("%w: at most %d cases can be imported per request", ErrEvaluationArgument, maxEvaluationImportBatch)
	}
	records := make([]entity.EvaluationCase, 0, len(cases))
	failureCount := 0
	for _, item := range cases {
		trimmedQuestion := strings.TrimSpace(item.Question)
		if trimmedQuestion == "" {
			failureCount++
			continue
		}
		records = append(records, entity.EvaluationCase{
			ID:               common.GenerateUUID(),
			DatasetID:        datasetID,
			Question:         trimmedQuestion,
			ReferenceAnswer:  item.ReferenceAnswer,
			RelevantDocIDs:   toJSONSlice(item.RelevantDocIDs),
			RelevantChunkIDs: toJSONSlice(item.RelevantChunkIDs),
			Metadata:         item.CaseMetadata,
		})
	}
	if len(records) == 0 {
		return 0, failureCount, nil
	}
	err := dao.DB.WithContext(ctx).CreateInBatches(&records, 300).Error
	if err != nil {
		return 0, len(cases), err
	}
	return len(records), failureCount, nil
}

// DeleteCase removes one test case of a tenant-visible dataset.
func (s *EvaluationService) DeleteCase(ctx context.Context, datasetID, caseID string) error {
	if _, err := s.GetDataset(ctx, datasetID); err != nil {
		return err
	}
	result := dao.DB.WithContext(ctx).Unscoped().
		Where("id = ? AND dataset_id = ?", caseID, datasetID).
		Delete(&entity.EvaluationCase{})
	if result.Error != nil {
		return result.Error
	}
	if result.RowsAffected == 0 {
		return fmt.Errorf("%w: test case not found", ErrEvaluationArgument)
	}
	return nil
}

// maxEvaluationReferenceIDs bounds one resolve call so a crafted request cannot
// force an unbounded terms query against the document engine.
const maxEvaluationReferenceIDs = 500

// evaluationReferencePreviewRunes caps the chunk content returned to pickers.
const evaluationReferencePreviewRunes = 300

// EvaluationReferenceDocument names one ground-truth document.
type EvaluationReferenceDocument struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	KbID string `json:"kb_id"`
}

// EvaluationReferenceChunk previews one ground-truth chunk.
type EvaluationReferenceChunk struct {
	ID           string `json:"id"`
	Content      string `json:"content"`
	DocumentID   string `json:"document_id"`
	DocumentName string `json:"document_name"`
}

// EvaluationReferences resolves ground-truth ids into readable display data.
type EvaluationReferences struct {
	Documents []EvaluationReferenceDocument `json:"documents"`
	Chunks    []EvaluationReferenceChunk    `json:"chunks"`
}

func dedupeEvaluationIDs(values []string) []string {
	seen := make(map[string]struct{}, len(values))
	out := make([]string, 0, len(values))
	for _, value := range values {
		value = strings.TrimSpace(value)
		if value == "" {
			continue
		}
		if _, ok := seen[value]; ok {
			continue
		}
		seen[value] = struct{}{}
		out = append(out, value)
	}
	return out
}

func firstChunkString(chunk map[string]interface{}, keys ...string) string {
	for _, key := range keys {
		switch value := chunk[key].(type) {
		case string:
			if value != "" {
				return value
			}
		case []string:
			if len(value) > 0 {
				return value[0]
			}
		case []interface{}:
			if len(value) > 0 {
				if str, ok := value[0].(string); ok && str != "" {
					return str
				}
			}
		}
	}
	return ""
}

// ResolveReferences maps relevant document and chunk ids of a tenant-visible
// dataset to names and content previews for the case editor. Ids outside the
// dataset's knowledge bases (or already deleted) are simply absent from the
// response; callers fall back to showing the raw id.
func (s *EvaluationService) ResolveReferences(ctx context.Context, datasetID string, docIDs, chunkIDs []string) (*EvaluationReferences, error) {
	dataset, err := s.GetDataset(ctx, datasetID)
	if err != nil {
		return nil, err
	}
	docIDs = dedupeEvaluationIDs(docIDs)
	chunkIDs = dedupeEvaluationIDs(chunkIDs)
	if len(docIDs) > maxEvaluationReferenceIDs || len(chunkIDs) > maxEvaluationReferenceIDs {
		return nil, fmt.Errorf("%w: at most %d ids per resolve call", ErrEvaluationArgument, maxEvaluationReferenceIDs)
	}
	refs := &EvaluationReferences{
		Documents: make([]EvaluationReferenceDocument, 0, len(docIDs)),
		Chunks:    make([]EvaluationReferenceChunk, 0, len(chunkIDs)),
	}
	kbIDs := fromJSONSlice(dataset.KbIDs)
	if len(kbIDs) == 0 {
		return refs, nil
	}

	if len(docIDs) > 0 {
		var documents []entity.Document
		if err := dao.DB.WithContext(ctx).
			Where("id IN ? AND kb_id IN ?", docIDs, kbIDs).
			Find(&documents).Error; err != nil {
			return nil, err
		}
		for _, document := range documents {
			name := document.ID
			if document.Name != nil && *document.Name != "" {
				name = *document.Name
			}
			refs.Documents = append(refs.Documents, EvaluationReferenceDocument{
				ID:   document.ID,
				Name: name,
				KbID: document.KbID,
			})
		}
	}

	if len(chunkIDs) == 0 {
		return refs, nil
	}
	docEngine := s.docEngine
	if docEngine == nil {
		docEngine = engine.Get()
	}
	if docEngine == nil {
		return nil, fmt.Errorf("document engine is not initialized")
	}
	searchResp, err := docEngine.Search(ctx, &types.SearchRequest{
		IndexNames: []string{fmt.Sprintf("ragflow_%s", dataset.TenantID)},
		KbIDs:      kbIDs,
		Filter:     map[string]interface{}{"id": chunkIDs},
		Limit:      len(chunkIDs),
		// Ground truth may reference chunks the user switched off; the picker
		// still has to name them.
		IncludeUnavailable: true,
		SelectFields:       []string{"id", "content_with_weight", "doc_id", "docnm_kwd"},
	})
	if err != nil {
		return nil, err
	}
	for _, chunk := range searchResp.Chunks {
		id := chunkID(chunk)
		if id == "" {
			continue
		}
		content := firstChunkString(chunk, "content_with_weight", "content")
		if runeCount := utf8.RuneCountInString(content); runeCount > evaluationReferencePreviewRunes {
			content = string([]rune(content)[:evaluationReferencePreviewRunes])
		}
		refs.Chunks = append(refs.Chunks, EvaluationReferenceChunk{
			ID:           id,
			Content:      content,
			DocumentID:   chunkDocID(chunk),
			DocumentName: firstChunkString(chunk, "docnm_kwd", "docnm"),
		})
	}
	return refs, nil
}

// ListRuns returns all runs of a dataset, newest first.
func (s *EvaluationService) ListRuns(ctx context.Context, datasetID string) ([]entity.EvaluationRun, error) {
	if _, err := s.GetDataset(ctx, datasetID); err != nil {
		return nil, err
	}
	runs := make([]entity.EvaluationRun, 0)
	err := dao.DB.WithContext(ctx).
		Where("dataset_id = ?", datasetID).
		Order("create_time DESC").
		Find(&runs).Error
	return runs, err
}

// ListRunsPaginated returns paginated runs of a dataset, newest first.
func (s *EvaluationService) ListRunsPaginated(ctx context.Context, datasetID string, page, pageSize int) (int64, []entity.EvaluationRun, error) {
	if _, err := s.GetDataset(ctx, datasetID); err != nil {
		return 0, nil, err
	}
	scope := dao.DB.WithContext(ctx).Model(&entity.EvaluationRun{}).Where("dataset_id = ?", datasetID)
	var total int64
	if err := scope.Count(&total).Error; err != nil {
		return 0, nil, err
	}
	runs := make([]entity.EvaluationRun, 0)
	err := scope.Order("create_time DESC").
		Offset((page - 1) * pageSize).Limit(pageSize).
		Find(&runs).Error
	return total, runs, err
}

// GetRun returns a run visible through its dataset's tenant scope.
func (s *EvaluationService) GetRun(ctx context.Context, runID string) (*entity.EvaluationRun, error) {
	var run entity.EvaluationRun
	err := dao.DB.WithContext(ctx).Where("id = ?", runID).Take(&run).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, ErrEvaluationRunNotFound
	}
	if err != nil {
		return nil, err
	}
	if _, err := s.GetDataset(ctx, run.DatasetID); err != nil {
		return nil, ErrEvaluationRunNotFound
	}
	return &run, nil
}

// ListRunResults returns every stored result of a tenant-visible run in creation order.
func (s *EvaluationService) ListRunResults(ctx context.Context, runID string) ([]entity.EvaluationResult, error) {
	if _, err := s.GetRun(ctx, runID); err != nil {
		return nil, err
	}
	results := make([]entity.EvaluationResult, 0)
	err := dao.DB.WithContext(ctx).
		Where("run_id = ?", runID).
		Order("create_time ASC").
		Find(&results).Error
	return results, err
}

// ListRunResultsPaginated returns paginated results of a tenant-visible run in creation order.
func (s *EvaluationService) ListRunResultsPaginated(ctx context.Context, runID string, page, pageSize int) (int64, []entity.EvaluationResult, error) {
	if _, err := s.GetRun(ctx, runID); err != nil {
		return 0, nil, err
	}
	scope := dao.DB.WithContext(ctx).Model(&entity.EvaluationResult{}).Where("run_id = ?", runID)
	var total int64
	if err := scope.Count(&total).Error; err != nil {
		return 0, nil, err
	}
	results := make([]entity.EvaluationResult, 0)
	err := scope.Order("create_time ASC").
		Offset((page - 1) * pageSize).Limit(pageSize).
		Find(&results).Error
	return total, results, err
}

// CancelRun cancels a PENDING or RUNNING evaluation run.
func (s *EvaluationService) CancelRun(ctx context.Context, runID string) error {
	run, err := s.GetRun(ctx, runID)
	if err != nil {
		return err
	}
	if run.Status != entity.EvaluationRunStatusPending && run.Status != entity.EvaluationRunStatusRunning {
		return fmt.Errorf("%w: evaluation run is not active", ErrEvaluationArgument)
	}
	if cancel, ok := s.activeRuns.Load(runID); ok {
		cancel.(context.CancelFunc)()
	}
	now := time.Now().UnixMilli()
	return dao.DB.WithContext(ctx).Model(&entity.EvaluationRun{}).
		Where("id = ? AND status IN ?", runID, []string{entity.EvaluationRunStatusPending, entity.EvaluationRunStatusRunning}).
		Updates(map[string]interface{}{
			"status":        entity.EvaluationRunStatusCancelled,
			"complete_time": now,
		}).Error
}

// DeleteRun deletes an evaluation run and its stored results.
func (s *EvaluationService) DeleteRun(ctx context.Context, runID string) error {
	run, err := s.GetRun(ctx, runID)
	if err != nil {
		return err
	}
	if run.Status == entity.EvaluationRunStatusPending || run.Status == entity.EvaluationRunStatusRunning {
		if cancel, ok := s.activeRuns.Load(runID); ok {
			cancel.(context.CancelFunc)()
		}
	}
	return dao.DB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := tx.Unscoped().Where("run_id = ?", runID).Delete(&entity.EvaluationResult{}).Error; err != nil {
			return err
		}
		return tx.Unscoped().Where("id = ?", runID).Delete(&entity.EvaluationRun{}).Error
	})
}

// StartRun snapshots the dialog configuration and executes the evaluation in
// the background, returning the new run ID.
func (s *EvaluationService) StartRun(ctx context.Context, datasetID, dialogID, name string, judge *EvaluationJudgeOptions) (string, error) {
	userID, tenantID := evaluationIdentity(ctx)
	if _, err := s.GetDataset(ctx, datasetID); err != nil {
		return "", err
	}
	var caseCount int64
	if err := dao.DB.WithContext(ctx).Model(&entity.EvaluationCase{}).
		Where("dataset_id = ?", datasetID).Count(&caseCount).Error; err != nil {
		return "", err
	}
	if caseCount == 0 {
		return "", fmt.Errorf("%w: evaluation dataset has no test cases", ErrEvaluationArgument)
	}
	dialog, err := s.chatDAO.GetDialogByID(ctx, dao.DB, dialogID)
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return "", fmt.Errorf("%w: chat assistant not found or inaccessible", ErrEvaluationArgument)
	}
	if err != nil {
		return "", err
	}
	if dialog == nil || dialog.TenantID != tenantID {
		return "", fmt.Errorf("%w: chat assistant not found or inaccessible", ErrEvaluationArgument)
	}
	name = strings.TrimSpace(name)
	if name == "" {
		name = "Evaluation Run " + time.Now().Format("2006-01-02 15:04:05")
	} else if utf8.RuneCountInString(name) > maxEvaluationNameLength {
		return "", fmt.Errorf("%w: name must be at most %d characters", ErrEvaluationArgument, maxEvaluationNameLength)
	}
	snapshot, err := chatConfigSnapshot(dialog)
	if err != nil {
		return "", err
	}
	if judge != nil && judge.Enabled {
		snapshot["judge_enabled"] = true
		if judge.Model != "" {
			snapshot["judge_model"] = judge.Model
		}
	}
	now := time.Now().UnixMilli()
	runID := common.GenerateUUID()
	run := &entity.EvaluationRun{
		ID:             runID,
		DatasetID:      datasetID,
		DialogID:       dialogID,
		Name:           name,
		ConfigSnapshot: snapshot,
		Status:         entity.EvaluationRunStatusPending,
		TotalCases:     int(caseCount),
		OwnerID:        s.instanceID,
		HeartbeatTime:  now,
		CreatedBy:      userID,
	}
	if err := dao.DB.WithContext(ctx).Create(run).Error; err != nil {
		return "", err
	}

	baseCtx := s.lifecycleCtx
	if baseCtx == nil {
		baseCtx = context.Background()
	}
	runCtx, runCancel := context.WithCancel(permission.WithIdentity(baseCtx, userID, tenantID))
	s.activeRuns.Store(runID, runCancel)

	s.wg.Add(1)
	go func() {
		defer s.wg.Done()
		defer func() {
			s.activeRuns.Delete(runID)
			runCancel()
		}()
		s.executeEvaluation(runCtx, runID, datasetID, dialog, judge)
	}()
	return runID, nil
}

func chatConfigSnapshot(dialog *entity.Chat) (entity.JSONMap, error) {
	raw, err := json.Marshal(dialog)
	if err != nil {
		return nil, err
	}
	var snapshot entity.JSONMap
	if err := json.Unmarshal(raw, &snapshot); err != nil {
		return nil, err
	}
	return snapshot, nil
}

// ReconcileStaleRuns fails runs whose heartbeat has expired beyond staleAfter.
// Using a heartbeat threshold prevents a starting replica from clobbering runs
// that are actively executing on another healthy replica.
func (s *EvaluationService) ReconcileStaleRuns(ctx context.Context, staleAfter time.Duration) error {
	if staleAfter <= 0 {
		staleAfter = DefaultEvaluationRunStaleAfter
	}
	now := time.Now().UnixMilli()
	cutoff := now - staleAfter.Milliseconds()
	return dao.DB.WithContext(ctx).Model(&entity.EvaluationRun{}).
		Where("status IN ? AND ((heartbeat_time > 0 AND heartbeat_time < ?) OR (heartbeat_time = 0 AND create_time < ?))",
			[]string{entity.EvaluationRunStatusPending, entity.EvaluationRunStatusRunning}, cutoff, cutoff).
		Updates(map[string]interface{}{
			"status":        entity.EvaluationRunStatusFailed,
			"error_message": "evaluation run interrupted before completion",
			"complete_time": now,
		}).Error
}

func (s *EvaluationService) touchRunHeartbeat(ctx context.Context, runID string, completedCases, failedCases int) {
	_ = dao.DB.WithContext(ctx).Model(&entity.EvaluationRun{}).
		Where("id = ?", runID).
		Updates(map[string]interface{}{
			"heartbeat_time":  time.Now().UnixMilli(),
			"completed_cases": completedCases,
			"failed_cases":    failedCases,
		}).Error
}

func (s *EvaluationService) isDatasetStillValid(ctx context.Context, datasetID string) bool {
	var count int64
	if err := dao.DB.WithContext(ctx).Model(&entity.EvaluationDataset{}).
		Where("id = ? AND status = ?", datasetID, evaluationStatusValid).
		Count(&count).Error; err != nil {
		return true
	}
	return count > 0
}

func (s *EvaluationService) isRunCancelled(ctx context.Context, runID string) bool {
	if ctx.Err() != nil {
		return true
	}
	var status string
	if err := dao.DB.WithContext(ctx).Model(&entity.EvaluationRun{}).
		Select("status").Where("id = ?", runID).Scan(&status).Error; err != nil {
		return false
	}
	return status == entity.EvaluationRunStatusCancelled
}

func (s *EvaluationService) executeEvaluation(ctx context.Context, runID, datasetID string, dialog *entity.Chat, judge *EvaluationJudgeOptions) {
	defer func() {
		if r := recover(); r != nil {
			common.Error(fmt.Sprintf("evaluation: run %s panicked", runID), fmt.Errorf("%v", r))
			s.finishRun(context.Background(), runID, entity.EvaluationRunStatusFailed, nil, 0, fmt.Sprintf("internal panic: %v", r))
		}
	}()

	// Acquire bounded worker slot.
	if s.sem != nil {
		select {
		case s.sem <- struct{}{}:
			defer func() { <-s.sem }()
		case <-ctx.Done():
			s.finishRun(context.Background(), runID, entity.EvaluationRunStatusCancelled, nil, 0, "evaluation run cancelled")
			return
		}
	}

	if s.isRunCancelled(ctx, runID) || !s.isDatasetStillValid(ctx, datasetID) {
		s.finishRun(context.Background(), runID, entity.EvaluationRunStatusCancelled, nil, 0, "evaluation run cancelled")
		return
	}

	_ = dao.DB.WithContext(ctx).Model(&entity.EvaluationRun{}).
		Where("id = ? AND status = ?", runID, entity.EvaluationRunStatusPending).
		Updates(map[string]interface{}{
			"status":         entity.EvaluationRunStatusRunning,
			"heartbeat_time": time.Now().UnixMilli(),
		}).Error

	var cases []entity.EvaluationCase
	if err := dao.DB.WithContext(ctx).Where("dataset_id = ?", datasetID).Order("create_time ASC").Find(&cases).Error; err != nil {
		if ctx.Err() != nil {
			s.finishRun(context.Background(), runID, entity.EvaluationRunStatusCancelled, nil, 0, "evaluation run cancelled")
			return
		}
		common.Error("evaluation: list cases failed", err, zap.String("run_id", runID))
		s.finishRun(context.Background(), runID, entity.EvaluationRunStatusFailed, nil, 0, err.Error())
		return
	}
	if len(cases) == 0 {
		s.finishRun(context.Background(), runID, entity.EvaluationRunStatusFailed, nil, 0, "evaluation dataset has no test cases")
		return
	}

	_ = dao.DB.WithContext(ctx).Model(&entity.EvaluationRun{}).
		Where("id = ?", runID).
		Update("total_cases", len(cases)).Error

	// Keep heartbeat fresh while slow LLM calls run.
	hbStop := make(chan struct{})
	defer close(hbStop)
	interval := s.heartbeatInterval
	if interval <= 0 {
		interval = defaultHeartbeatInterval
	}
	go func() {
		ticker := time.NewTicker(interval)
		defer ticker.Stop()
		for {
			select {
			case <-ticker.C:
				_ = dao.DB.WithContext(context.Background()).Model(&entity.EvaluationRun{}).
					Where("id = ? AND status = ?", runID, entity.EvaluationRunStatusRunning).
					Update("heartbeat_time", time.Now().UnixMilli()).Error
			case <-hbStop:
				return
			}
		}
	}()

	var results []entity.EvaluationResult
	var failedCases int
	var lastErr string
	for i := range cases {
		if s.isRunCancelled(ctx, runID) || !s.isDatasetStillValid(ctx, datasetID) {
			s.finishRun(context.Background(), runID, entity.EvaluationRunStatusCancelled, results, failedCases, "evaluation run cancelled")
			return
		}
		caseTimeout := s.caseTimeout
		if caseTimeout <= 0 {
			caseTimeout = defaultCaseTimeout
		}
		caseCtx, caseCancel := context.WithTimeout(ctx, caseTimeout)
		result, err := s.evaluateCase(caseCtx, runID, &cases[i], dialog, judge)
		caseCancel()
		if err != nil {
			if ctx.Err() != nil {
				s.finishRun(context.Background(), runID, entity.EvaluationRunStatusCancelled, results, failedCases, "evaluation run cancelled")
				return
			}
			failedCases++
			lastErr = err.Error()
			common.Error("evaluation: case failed", err, zap.String("run_id", runID), zap.String("case_id", cases[i].ID))
			s.touchRunHeartbeat(ctx, runID, len(results), failedCases)
			continue
		}
		results = append(results, *result)
		s.touchRunHeartbeat(ctx, runID, len(results), failedCases)
	}

	if len(results) == 0 {
		if lastErr == "" {
			lastErr = "all evaluation cases failed"
		}
		s.finishRun(context.Background(), runID, entity.EvaluationRunStatusFailed, results, failedCases, lastErr)
		return
	}
	s.finishRun(context.Background(), runID, entity.EvaluationRunStatusCompleted, results, failedCases, "")
}

func (s *EvaluationService) evaluateCase(ctx context.Context, runID string, testCase *entity.EvaluationCase, dialog *entity.Chat, judge *EvaluationJudgeOptions) (*entity.EvaluationResult, error) {
	messages := []map[string]interface{}{{"role": "user", "content": testCase.Question}}
	start := time.Now()
	final, err := s.runPipelineTurn(ctx, dialog, messages)
	if err != nil {
		return nil, err
	}
	executionTime := time.Since(start).Seconds()

	chunks := referenceChunks(final.Reference)
	chunkIDs := make([]string, 0, len(chunks))
	docIDs := make([]string, 0, len(chunks))
	for _, chunk := range chunks {
		if id := chunkID(chunk); id != "" {
			chunkIDs = append(chunkIDs, id)
		}
		if docID := chunkDocID(chunk); docID != "" {
			docIDs = append(docIDs, docID)
		}
	}

	slice := make(entity.JSONSlice, 0, len(chunks))
	for _, chunk := range chunks {
		slice = append(slice, chunk)
	}

	relevantChunkIDs := fromJSONSlice(testCase.RelevantChunkIDs)
	relevantDocIDs := fromJSONSlice(testCase.RelevantDocIDs)
	metrics := computeEvaluationMetrics(final.Answer, chunkIDs, relevantChunkIDs, docIDs, relevantDocIDs)
	tokenUsage := evaluationTokenUsage(final)

	if judge != nil && judge.Enabled {
		scores, tokens, judgeErrs := judgeOneResult(ctx, s.judge, evaluationJudgeModelRef(judge, dialog),
			testCase.Question, final.Answer, chunks, testCase.ReferenceAnswer)
		metrics, tokenUsage = applyJudgeScores(metrics, tokenUsage, scores, tokens)
		for _, msg := range judgeErrs {
			common.Error("evaluation: judge metric failed", errors.New(msg),
				zap.String("run_id", runID), zap.String("case_id", testCase.ID))
		}
	}

	result := &entity.EvaluationResult{
		ID:              common.GenerateUUID(),
		RunID:           runID,
		CaseID:          testCase.ID,
		Question:        testCase.Question,
		ReferenceAnswer: testCase.ReferenceAnswer,
		GeneratedAnswer: final.Answer,
		RetrievedChunks: slice,
		Metrics:         metrics,
		ExecutionTime:   executionTime,
		TokenUsage:      tokenUsage,
	}
	if err := dao.DB.WithContext(ctx).Create(result).Error; err != nil {
		return nil, err
	}
	return result, nil
}

// cloneDialogWithQuoteEnabled returns a shallow copy of dialog with
// prompt_config["quote"] forced to true so every pipeline path (standard RAG,
// agentic RAG, and SQL RAG) populates Reference["chunks"] for retrieval metrics.
func cloneDialogWithQuoteEnabled(dialog *entity.Chat) (*entity.Chat, bool) {
	if dialog == nil {
		return nil, true
	}
	originalQuote := true
	if dialog.PromptConfig != nil {
		if q, ok := dialog.PromptConfig["quote"].(bool); ok {
			originalQuote = q
		}
	}
	cloned := *dialog
	promptCopy := make(entity.JSONMap, len(dialog.PromptConfig)+1)
	for k, v := range dialog.PromptConfig {
		promptCopy[k] = v
	}
	promptCopy["quote"] = true
	cloned.PromptConfig = promptCopy
	return &cloned, originalQuote
}

func isPipelineErrorAnswer(answer string) (string, bool) {
	trimmed := strings.TrimSpace(answer)
	if strings.HasPrefix(trimmed, "**ERROR**:") {
		return strings.TrimSpace(strings.TrimPrefix(trimmed, "**ERROR**:")), true
	}
	return "", false
}

func (s *EvaluationService) runPipelineTurn(ctx context.Context, dialog *entity.Chat, messages []map[string]interface{}) (*AsyncChatResult, error) {
	evalDialog, originalQuote := cloneDialogWithQuoteEnabled(dialog)
	results, err := s.pipeline.AsyncChat(ctx, evalDialog, messages, false, map[string]interface{}{"quote": true})
	if err != nil {
		return nil, err
	}
	var final *AsyncChatResult
	for res := range results {
		res := res
		if res.Final {
			final = &res
		}
	}
	if final == nil {
		return nil, errors.New("chat pipeline produced no final answer")
	}
	if errMsg, isErr := isPipelineErrorAnswer(final.Answer); isErr {
		if errMsg == "" {
			errMsg = "unknown pipeline error"
		}
		return nil, fmt.Errorf("chat pipeline error: %s", errMsg)
	}
	if !originalQuote {
		final.Answer = stripCitations(final.Answer)
	}
	return final, nil
}

func referenceChunks(reference map[string]interface{}) []map[string]interface{} {
	if reference == nil {
		return nil
	}
	switch typed := reference["chunks"].(type) {
	case []map[string]interface{}:
		return typed
	case []interface{}:
		chunks := make([]map[string]interface{}, 0, len(typed))
		for _, item := range typed {
			if chunk, ok := item.(map[string]interface{}); ok {
				chunks = append(chunks, chunk)
			}
		}
		return chunks
	}
	return nil
}

func chunkID(chunk map[string]interface{}) string {
	for _, key := range []string{"chunk_id", "id"} {
		if value, ok := chunk[key].(string); ok && value != "" {
			return value
		}
	}
	return ""
}

func chunkDocID(chunk map[string]interface{}) string {
	for _, key := range []string{"document_id", "doc_id"} {
		if value, ok := chunk[key].(string); ok && value != "" {
			return value
		}
	}
	return ""
}

func evaluationTokenUsage(final *AsyncChatResult) entity.JSONMap {
	if final.Usage == nil {
		return nil
	}
	return entity.JSONMap{
		"prompt_tokens":     final.Usage.PromptTokens,
		"completion_tokens": final.Usage.CompletionTokens,
		"total_tokens":      final.Usage.TotalTokens,
	}
}

// computeEvaluationMetrics computes retrieval precision/recall/f1/hit_rate/mrr
// against ground-truth chunk IDs (or falling back to document IDs when chunk
// IDs are omitted), plus basic generation signals.
func computeEvaluationMetrics(answer string, retrievedChunkIDs, relevantChunkIDs, retrievedDocIDs, relevantDocIDs []string) entity.JSONMap {
	metrics := entity.JSONMap{}
	if len(relevantChunkIDs) > 0 {
		for key, value := range computeRetrievalMetrics(retrievedChunkIDs, relevantChunkIDs) {
			metrics[key] = value
		}
	} else if len(relevantDocIDs) > 0 {
		for key, value := range computeRetrievalMetrics(retrievedDocIDs, relevantDocIDs) {
			metrics[key] = value
		}
	}
	metrics["answer_length"] = float64(utf8.RuneCountInString(answer))
	metrics["has_answer"] = 0.0
	if strings.TrimSpace(answer) != "" {
		metrics["has_answer"] = 1.0
	}
	return metrics
}

func computeRetrievalMetrics(retrievedIDs, relevantIDs []string) map[string]float64 {
	retrieved := make(map[string]bool, len(retrievedIDs))
	uniqueOrder := make([]string, 0, len(retrievedIDs))
	for _, id := range retrievedIDs {
		if !retrieved[id] {
			retrieved[id] = true
			uniqueOrder = append(uniqueOrder, id)
		}
	}
	relevant := make(map[string]bool, len(relevantIDs))
	for _, id := range relevantIDs {
		relevant[id] = true
	}

	var hits int
	for id := range retrieved {
		if relevant[id] {
			hits++
		}
	}

	precision := 0.0
	if len(retrieved) > 0 {
		precision = float64(hits) / float64(len(retrieved))
	}
	recall := 0.0
	if len(relevant) > 0 {
		recall = float64(hits) / float64(len(relevant))
	}
	f1 := 0.0
	if precision+recall > 0 {
		f1 = 2 * precision * recall / (precision + recall)
	}
	hitRate := 0.0
	if hits > 0 {
		hitRate = 1.0
	}
	mrr := 0.0
	for i, id := range uniqueOrder {
		if relevant[id] {
			mrr = 1.0 / float64(i+1)
			break
		}
	}

	return map[string]float64{
		"precision": precision,
		"recall":    recall,
		"f1_score":  f1,
		"hit_rate":  hitRate,
		"mrr":       mrr,
	}
}

// summarizeEvaluationResults averages every numeric metric across results.
func summarizeEvaluationResults(results []entity.EvaluationResult) entity.JSONMap {
	if len(results) == 0 {
		return entity.JSONMap{}
	}
	sums := map[string]float64{}
	counts := map[string]int{}
	tokenSums := map[string]float64{}
	var totalExecution float64
	for i := range results {
		totalExecution += results[i].ExecutionTime
		for key, value := range results[i].Metrics {
			number, ok := value.(float64)
			if !ok {
				continue
			}
			sums[key] += number
			counts[key]++
		}
		for key, value := range results[i].TokenUsage {
			if number, ok := common.ToFloat(value); ok {
				tokenSums[key] += number
			}
		}
	}
	summary := entity.JSONMap{
		"total_cases":             len(results),
		"avg_execution_time":      totalExecution / float64(len(results)),
		"total_prompt_tokens":     tokenSums["prompt_tokens"],
		"total_completion_tokens": tokenSums["completion_tokens"],
		"total_tokens":            tokenSums["total_tokens"],
	}
	if judgeTokens := tokenSums[evaluationJudgeTotalTokensKey]; judgeTokens > 0 {
		summary["total_judge_tokens"] = judgeTokens
	}
	for key, sum := range sums {
		summary["avg_"+key] = sum / float64(counts[key])
	}
	return summary
}

func (s *EvaluationService) finishRun(ctx context.Context, runID, status string, results []entity.EvaluationResult, failedCases int, errMsg string) {
	now := time.Now().UnixMilli()
	updates := map[string]interface{}{
		"status":          status,
		"completed_cases": len(results),
		"failed_cases":    failedCases,
		"heartbeat_time":  now,
		"complete_time":   now,
	}
	if errMsg != "" {
		updates["error_message"] = errMsg
	}
	if status == entity.EvaluationRunStatusCompleted || len(results) > 0 {
		updates["metrics_summary"] = summarizeEvaluationResults(results)
	}
	if err := dao.DB.WithContext(ctx).Model(&entity.EvaluationRun{}).
		Where("id = ?", runID).Updates(updates).Error; err != nil {
		common.Error("evaluation: finish run failed", err, zap.String("run_id", runID))
	}
}

// EvaluationRecommendation is one configuration suggestion derived from a run summary.
type EvaluationRecommendation struct {
	Issue             string                 `json:"issue"`
	IssueCode         string                 `json:"issue_code"`
	Severity          string                 `json:"severity"`
	Description       string                 `json:"description"`
	DescriptionCode   string                 `json:"description_code"`
	DescriptionParams map[string]interface{} `json:"description_params,omitempty"`
	Suggestions       []string               `json:"suggestions"`
	SuggestionCodes   []string               `json:"suggestion_codes"`
}

// GetRecommendations applies the rule set to a run's metric summary.
func (s *EvaluationService) GetRecommendations(ctx context.Context, runID string) ([]EvaluationRecommendation, error) {
	run, err := s.GetRun(ctx, runID)
	if err != nil {
		return nil, err
	}
	return buildEvaluationRecommendations(run.MetricsSummary), nil
}

func buildEvaluationRecommendations(summary entity.JSONMap) []EvaluationRecommendation {
	if len(summary) == 0 {
		return nil
	}
	numeric := func(key string, fallback float64) float64 {
		if value, ok := summary[key].(float64); ok {
			return value
		}
		return fallback
	}
	var recommendations []EvaluationRecommendation
	if numeric("avg_precision", 1.0) < 0.7 {
		recommendations = append(recommendations, EvaluationRecommendation{
			Issue:           "Low Precision",
			IssueCode:       "lowPrecision",
			Severity:        "high",
			Description:     "System is retrieving many irrelevant chunks",
			DescriptionCode: "manyIrrelevantChunks",
			Suggestions: []string{
				"Increase similarity_threshold to filter out less relevant chunks",
				"Enable reranking to improve chunk ordering",
				"Reduce top_n to return fewer chunks",
			},
			SuggestionCodes: []string{
				"increaseSimilarityThreshold",
				"enableReranking",
				"reduceTopK",
			},
		})
	}
	if numeric("avg_recall", 1.0) < 0.7 {
		recommendations = append(recommendations, EvaluationRecommendation{
			Issue:           "Low Recall",
			IssueCode:       "lowRecall",
			Severity:        "high",
			Description:     "System is missing relevant chunks",
			DescriptionCode: "missingRelevantChunks",
			Suggestions: []string{
				"Increase top_n to retrieve more chunks",
				"Lower similarity_threshold to be more inclusive",
				"Enable hybrid search (keyword + semantic)",
				"Check chunk size - may be too large or too small",
			},
			SuggestionCodes: []string{
				"increaseTopK",
				"lowerSimilarityThreshold",
				"enableHybridSearch",
				"checkChunkSize",
			},
		})
	}
	if numeric("avg_faithfulness", 1.0) < 0.7 {
		recommendations = append(recommendations, EvaluationRecommendation{
			Issue:           "Hallucination Risk",
			IssueCode:       "lowFaithfulness",
			Severity:        "high",
			Description:     "Generated answers contain claims unsupported by the retrieved chunks",
			DescriptionCode: "unsupportedClaims",
			Suggestions: []string{
				"Tighten the system prompt to answer strictly from provided chunks",
				"Reduce top_n or raise similarity_threshold so less relevant chunks stop leaking in",
				"Enable reranking to put trustworthy chunks first",
			},
			SuggestionCodes: []string{
				"strengthenGroundingPrompt",
				"reduceTopK",
				"enableReranking",
			},
		})
	}
	if numeric("avg_answer_relevancy", 1.0) < 0.7 {
		recommendations = append(recommendations, EvaluationRecommendation{
			Issue:           "Low Answer Relevancy",
			IssueCode:       "lowAnswerRelevancy",
			Severity:        "medium",
			Description:     "Answers often miss what the question actually asks",
			DescriptionCode: "offTopicAnswers",
			Suggestions: []string{
				"Add question-intent guidance to the system prompt",
				"Enable multi-turn query rewriting for compound questions",
				"Review cases with low answer_relevancy scores for prompt gaps",
			},
			SuggestionCodes: []string{
				"improveAnswerPrompt",
				"enableQueryRewriting",
				"reviewLowRelevancyCases",
			},
		})
	}
	if avgTime := numeric("avg_execution_time", 0); avgTime > 5.0 {
		recommendations = append(recommendations, EvaluationRecommendation{
			Issue:           "Slow Response Time",
			IssueCode:       "slowResponseTime",
			Severity:        "medium",
			Description:     fmt.Sprintf("Average response time is %.2fs", avgTime),
			DescriptionCode: "slowResponseTime",
			DescriptionParams: map[string]interface{}{
				"time": fmt.Sprintf("%.2f", avgTime),
			},
			Suggestions: []string{
				"Reduce top_n to retrieve fewer chunks",
				"Optimize embedding model selection",
				"Consider caching frequently asked questions",
			},
			SuggestionCodes: []string{
				"reduceTopK",
				"optimizeEmbeddingModel",
				"cacheFrequentQuestions",
			},
		})
	}
	return recommendations
}
