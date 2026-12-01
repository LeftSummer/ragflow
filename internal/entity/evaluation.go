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

package entity

// EvaluationDataset is a ground-truth test set for RAG evaluation.
type EvaluationDataset struct {
	ID          string    `gorm:"column:id;primaryKey;size:32" json:"id"`
	UserID      string    `gorm:"column:user_id;size:32;not null;default:'';index" json:"user_id"`
	TenantID    string    `gorm:"column:tenant_id;size:32;not null;index" json:"tenant_id"`
	Name        string    `gorm:"column:name;size:255;not null;index" json:"name"`
	Description *string   `gorm:"column:description;type:longtext" json:"description,omitempty"`
	KbIDs       JSONSlice `gorm:"column:kb_ids;type:longtext;not null" json:"kb_ids"`
	CreatedBy   string    `gorm:"column:created_by;size:32;not null;index" json:"created_by"`
	CreateTime  int64     `gorm:"column:create_time;not null;index;autoCreateTime:milli" json:"create_time"`
	UpdateTime  int64     `gorm:"column:update_time;not null;autoUpdateTime:milli" json:"update_time"`
	Status      int64     `gorm:"column:status;not null;default:1;index" json:"status"`
}

// TableName specifies the table name.
func (EvaluationDataset) TableName() string {
	return "evaluation_datasets"
}

// EvaluationCase is one test question in an evaluation dataset.
type EvaluationCase struct {
	ID               string    `gorm:"column:id;primaryKey;size:32" json:"id"`
	DatasetID        string    `gorm:"column:dataset_id;size:32;not null;index" json:"dataset_id"`
	Question         string    `gorm:"column:question;type:longtext;not null" json:"question"`
	ReferenceAnswer  *string   `gorm:"column:reference_answer;type:longtext" json:"reference_answer,omitempty"`
	RelevantDocIDs   JSONSlice `gorm:"column:relevant_doc_ids;type:longtext" json:"relevant_doc_ids,omitempty"`
	RelevantChunkIDs JSONSlice `gorm:"column:relevant_chunk_ids;type:longtext" json:"relevant_chunk_ids,omitempty"`
	Metadata         JSONMap   `gorm:"column:metadata;type:longtext" json:"case_metadata,omitempty"`
	CreateTime       int64     `gorm:"column:create_time;not null;index;autoCreateTime:milli" json:"create_time"`
}

// TableName specifies the table name.
func (EvaluationCase) TableName() string {
	return "evaluation_cases"
}

// EvaluationRun is a single execution of an evaluation dataset against a chat assistant.
type EvaluationRun struct {
	ID             string  `gorm:"column:id;primaryKey;size:32" json:"id"`
	DatasetID      string  `gorm:"column:dataset_id;size:32;not null;index" json:"dataset_id"`
	DialogID       string  `gorm:"column:dialog_id;size:32;not null;index" json:"dialog_id"`
	Name           string  `gorm:"column:name;size:255;not null" json:"name"`
	ConfigSnapshot JSONMap `gorm:"column:config_snapshot;type:longtext;not null" json:"config_snapshot"`
	MetricsSummary JSONMap `gorm:"column:metrics_summary;type:longtext" json:"metrics_summary,omitempty"`
	Status         string  `gorm:"column:status;size:32;not null;default:PENDING" json:"status"`
	TotalCases     int     `gorm:"column:total_cases;not null;default:0" json:"total_cases"`
	CompletedCases int     `gorm:"column:completed_cases;not null;default:0" json:"completed_cases"`
	FailedCases    int     `gorm:"column:failed_cases;not null;default:0" json:"failed_cases"`
	ErrorMessage   string  `gorm:"column:error_message;type:longtext" json:"error_message,omitempty"`
	OwnerID        string  `gorm:"column:owner_id;size:64;not null;default:'';index" json:"-"`
	HeartbeatTime  int64   `gorm:"column:heartbeat_time;not null;default:0;index" json:"-"`
	CreatedBy      string  `gorm:"column:created_by;size:32;not null;index" json:"created_by"`
	CreateTime     int64   `gorm:"column:create_time;not null;index;autoCreateTime:milli" json:"create_time"`
	CompleteTime   *int64  `gorm:"column:complete_time" json:"complete_time,omitempty"`
}

// TableName specifies the table name.
func (EvaluationRun) TableName() string {
	return "evaluation_runs"
}

// EvaluationRun status values.
const (
	EvaluationRunStatusPending   = "PENDING"
	EvaluationRunStatusRunning   = "RUNNING"
	EvaluationRunStatusCompleted = "COMPLETED"
	EvaluationRunStatusFailed    = "FAILED"
	EvaluationRunStatusCancelled = "CANCELLED"
)

// EvaluationResult is the outcome of one test case within an evaluation run.
type EvaluationResult struct {
	ID              string    `gorm:"column:id;primaryKey;size:32" json:"id"`
	RunID           string    `gorm:"column:run_id;size:32;not null;index" json:"run_id"`
	CaseID          string    `gorm:"column:case_id;size:32;not null;index" json:"case_id"`
	Question        string    `gorm:"column:question;type:longtext" json:"question,omitempty"`
	ReferenceAnswer *string   `gorm:"column:reference_answer;type:longtext" json:"reference_answer,omitempty"`
	GeneratedAnswer string    `gorm:"column:generated_answer;type:longtext;not null" json:"generated_answer"`
	RetrievedChunks JSONSlice `gorm:"column:retrieved_chunks;type:longtext;not null" json:"retrieved_chunks"`
	Metrics         JSONMap   `gorm:"column:metrics;type:longtext;not null" json:"metrics"`
	ExecutionTime   float64   `gorm:"column:execution_time;not null" json:"execution_time"`
	TokenUsage      JSONMap   `gorm:"column:token_usage;type:longtext" json:"token_usage,omitempty"`
	ErrorMessage    string    `gorm:"column:error_message;type:longtext" json:"error_message,omitempty"`
	CreateTime      int64     `gorm:"column:create_time;not null;autoCreateTime:milli" json:"create_time"`
}

// TableName specifies the table name.
func (EvaluationResult) TableName() string {
	return "evaluation_results"
}
