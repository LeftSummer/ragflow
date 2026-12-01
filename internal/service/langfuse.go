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
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"sync"
	"time"

	"ragflow/internal/common"
	"ragflow/internal/dao"
	"ragflow/internal/entity"

	"go.uber.org/zap"
	"gorm.io/gorm"
)

type langfuseCtxKeyType struct{}

var langfuseCtxKey = langfuseCtxKeyType{}

// LangfuseClientFromTenant returns a tracing client for the given tenant,
// or nil if Langfuse is not configured. Failures to look up credentials
// are non-fatal; Langfuse is observability, not a chat path requirement.
func LangfuseClientFromTenant(ctx context.Context, tenantID, chatID, modelName string) *LangfuseClient {
	if tenantID == "" {
		return nil
	}
	creds, err := getTenantLangfuse(tenantID)
	if err != nil || creds == nil {
		return nil
	}
	if creds.Host == "" || creds.PublicKey == "" || creds.SecretKey == "" {
		return nil
	}
	return NewLangfuseClient(creds.Host, creds.PublicKey, creds.SecretKey)
}

// getTenantLangfuse returns the Langfuse credentials for a tenant, or
// (nil, nil) when no row exists.
func getTenantLangfuse(tenantID string) (*entity.TenantLangfuse, error) {
	if tenantID == "" || dao.DB == nil {
		return nil, gorm.ErrInvalidDB
	}
	var row entity.TenantLangfuse
	err := dao.DB.Where("tenant_id = ?", tenantID).First(&row).Error
	if err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, nil
		}
		return nil, err
	}
	return &row, nil
}

// LangfuseClient posts complete OpenTelemetry spans to Langfuse's v4 OTLP
// ingestion endpoint. Writes are async; call Shutdown to drain pending events.
type LangfuseClient struct {
	Host      string
	PublicKey string
	SecretKey string
	HTTP      *http.Client

	events  chan []byte
	stop    chan struct{}
	stopped chan struct{}
	once    sync.Once

	mu     sync.Mutex
	traces map[string]LangfuseTrace
}

// NewLangfuseClient constructs a LangfuseClient with a 2-second HTTP timeout
// and starts a background worker. Call Shutdown to drain pending events.
func NewLangfuseClient(host, publicKey, secretKey string) *LangfuseClient {
	c := &LangfuseClient{
		Host:      host,
		PublicKey: publicKey,
		SecretKey: secretKey,
		HTTP:      &http.Client{Timeout: 2 * time.Second},
		events:    make(chan []byte, 1024),
		stop:      make(chan struct{}),
		stopped:   make(chan struct{}),
		traces:    make(map[string]LangfuseTrace),
	}
	go c.worker()
	return c
}

// LangfuseTrace is a single Langfuse trace (one per request).
type LangfuseTrace struct {
	ID        string                 `json:"id"`
	Name      string                 `json:"name"`
	UserID    string                 `json:"userId,omitempty"`
	SessionID string                 `json:"sessionId,omitempty"`
	Metadata  map[string]interface{} `json:"metadata,omitempty"`
	Timestamp string                 `json:"timestamp"`
}

// LangfuseSpan is a unit of work within a trace.
type LangfuseSpan struct {
	ID                  string                 `json:"id"`
	TraceID             string                 `json:"traceId"`
	ParentObservationID string                 `json:"parentObservationId,omitempty"`
	Name                string                 `json:"name"`
	StartTime           string                 `json:"startTime"`
	EndTime             string                 `json:"endTime,omitempty"`
	UserID              string                 `json:"userId,omitempty"`
	SessionID           string                 `json:"sessionId,omitempty"`
	Metadata            map[string]interface{} `json:"metadata,omitempty"`
	Input               interface{}            `json:"input,omitempty"`
	Output              interface{}            `json:"output,omitempty"`
}

// LangfuseGeneration is a complete model observation within a trace.
type LangfuseGeneration struct {
	ID                  string                 `json:"id"`
	TraceID             string                 `json:"traceId"`
	ParentObservationID string                 `json:"parentObservationId,omitempty"`
	Name                string                 `json:"name"`
	Model               string                 `json:"model,omitempty"`
	StartTime           string                 `json:"startTime"`
	EndTime             string                 `json:"endTime,omitempty"`
	UserID              string                 `json:"userId,omitempty"`
	SessionID           string                 `json:"sessionId,omitempty"`
	Metadata            map[string]interface{} `json:"metadata,omitempty"`
	Input               interface{}            `json:"input,omitempty"`
	Output              interface{}            `json:"output,omitempty"`
	Usage               *LangfuseUsage         `json:"usage,omitempty"`
}

// LangfuseUsage records prompt/completion/total token counts.
type LangfuseUsage struct {
	PromptTokens     int `json:"promptTokens"`
	CompletionTokens int `json:"completionTokens"`
	TotalTokens      int `json:"totalTokens"`
}

func (c *LangfuseClient) PostTrace(ctx context.Context, t LangfuseTrace) error {
	if c == nil {
		return fmt.Errorf("nil langfuse client")
	}
	c.mu.Lock()
	c.traces[t.ID] = t
	c.mu.Unlock()
	return nil
}

func (c *LangfuseClient) PostSpan(ctx context.Context, s LangfuseSpan) error {
	if c == nil {
		return fmt.Errorf("nil langfuse client")
	}
	trace := c.takeTrace(s.TraceID)
	span, err := newLangfuseSpan(s.Name, s.ID, s.TraceID, s.ParentObservationID, s.StartTime, s.EndTime, "span")
	if err != nil {
		c.restoreTrace(trace)
		return err
	}
	span.Attributes = append(span.Attributes, langfuseTraceAttributes(trace)...)
	span.Attributes = append(span.Attributes, langfuseObservationAttributes(s.Input, s.Output, s.Metadata)...)
	if trace.ID == "" {
		appendLangfuseStringAttribute(&span.Attributes, "user.id", s.UserID)
		appendLangfuseStringAttribute(&span.Attributes, "session.id", s.SessionID)
	}
	if err := c.enqueue(langfuseOTLPBody(span)); err != nil {
		c.restoreTrace(trace)
		return err
	}
	return nil
}

func (c *LangfuseClient) PostGeneration(ctx context.Context, g LangfuseGeneration) error {
	if c == nil {
		return fmt.Errorf("nil langfuse client")
	}
	trace := c.takeTrace(g.TraceID)
	span, err := newLangfuseSpan(g.Name, g.ID, g.TraceID, g.ParentObservationID, g.StartTime, g.EndTime, "generation")
	if err != nil {
		c.restoreTrace(trace)
		return err
	}
	span.Attributes = append(span.Attributes, langfuseTraceAttributes(trace)...)
	span.Attributes = append(span.Attributes, langfuseObservationAttributes(g.Input, g.Output, g.Metadata)...)
	if trace.ID == "" {
		appendLangfuseStringAttribute(&span.Attributes, "user.id", g.UserID)
		appendLangfuseStringAttribute(&span.Attributes, "session.id", g.SessionID)
	}
	appendLangfuseStringAttribute(&span.Attributes, "langfuse.observation.model.name", g.Model)
	if g.Usage != nil {
		usage, err := json.Marshal(map[string]int{
			"input":  g.Usage.PromptTokens,
			"output": g.Usage.CompletionTokens,
			"total":  g.Usage.TotalTokens,
		})
		if err != nil {
			c.restoreTrace(trace)
			return err
		}
		appendLangfuseStringAttribute(&span.Attributes, "langfuse.observation.usage_details", string(usage))
	}
	if err := c.enqueue(langfuseOTLPBody(span)); err != nil {
		c.restoreTrace(trace)
		return err
	}
	return nil
}

func (c *LangfuseClient) takeTrace(id string) LangfuseTrace {
	c.mu.Lock()
	defer c.mu.Unlock()
	trace := c.traces[id]
	delete(c.traces, id)
	return trace
}

func (c *LangfuseClient) restoreTrace(trace LangfuseTrace) {
	if trace.ID == "" {
		return
	}
	c.mu.Lock()
	c.traces[trace.ID] = trace
	c.mu.Unlock()
}

func (c *LangfuseClient) enqueue(body []byte) error {
	select {
	case <-c.stop:
		return fmt.Errorf("langfuse client is stopped")
	default:
	}
	select {
	case c.events <- body:
		return nil
	default:
		return fmt.Errorf("langfuse event buffer is full")
	}
}

func (c *LangfuseClient) worker() {
	defer close(c.stopped)
	for {
		select {
		case <-c.stop:
			drainCtx, cancel := context.WithTimeout(context.Background(), 1*time.Second)
			for {
				select {
				case body := <-c.events:
					if err := c.post(drainCtx, body); err != nil {
						common.Warn("Langfuse ingestion failed", zap.Error(err))
					}
				case <-drainCtx.Done():
					cancel()
					return
				default:
					cancel()
					return
				}
			}
		case body := <-c.events:
			if err := c.post(context.Background(), body); err != nil {
				common.Warn("Langfuse ingestion failed", zap.Error(err))
			}
		}
	}
}

func (c *LangfuseClient) post(ctx context.Context, body []byte) error {
	url := strings.TrimRight(c.Host, "/") + "/api/public/otel/v1/traces"
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, url, bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", basicAuth(c.PublicKey, c.SecretKey))
	req.Header.Set("x-langfuse-ingestion-version", "4")
	// The destination comes from tenant operator configuration, never span data.
	// codeql[go/request-forgery] False positive: c.Host is configured.
	res, err := c.HTTP.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		responseBody, _ := io.ReadAll(io.LimitReader(res.Body, 4096))
		return &LangfuseAPIError{StatusCode: res.StatusCode, Body: strings.TrimSpace(string(responseBody))}
	}
	_, _ = io.Copy(io.Discard, res.Body)
	return nil
}

func (c *LangfuseClient) Shutdown(ctx context.Context) error {
	if c == nil {
		return nil
	}
	c.mu.Lock()
	pending := make([]LangfuseTrace, 0, len(c.traces))
	for _, trace := range c.traces {
		pending = append(pending, trace)
	}
	c.traces = make(map[string]LangfuseTrace)
	c.mu.Unlock()
	for _, trace := range pending {
		span, err := newLangfuseSpan(trace.Name, trace.ID, trace.ID, "", trace.Timestamp, trace.Timestamp, "span")
		if err != nil {
			continue
		}
		span.Attributes = append(span.Attributes, langfuseTraceAttributes(trace)...)
		_ = c.enqueue(langfuseOTLPBody(span))
	}
	c.once.Do(func() { close(c.stop) })
	select {
	case <-c.stopped:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

type langfuseOTLPRequest struct {
	ResourceSpans []langfuseOTLPResourceSpans `json:"resourceSpans"`
}

type langfuseOTLPResourceSpans struct {
	Resource struct {
		Attributes []langfuseOTLPAttribute `json:"attributes"`
	} `json:"resource"`
	ScopeSpans []langfuseOTLPScopeSpans `json:"scopeSpans"`
}

type langfuseOTLPScopeSpans struct {
	Scope struct {
		Name string `json:"name"`
	} `json:"scope"`
	Spans []langfuseOTLPSpan `json:"spans"`
}

type langfuseOTLPSpan struct {
	TraceID           string                  `json:"traceId"`
	SpanID            string                  `json:"spanId"`
	ParentSpanID      string                  `json:"parentSpanId,omitempty"`
	Name              string                  `json:"name"`
	Kind              int                     `json:"kind"`
	StartTimeUnixNano string                  `json:"startTimeUnixNano"`
	EndTimeUnixNano   string                  `json:"endTimeUnixNano"`
	Attributes        []langfuseOTLPAttribute `json:"attributes"`
	Status            struct{}                `json:"status"`
}

type langfuseOTLPAttribute struct {
	Key   string `json:"key"`
	Value struct {
		StringValue string `json:"stringValue"`
	} `json:"value"`
}

func newLangfuseSpan(name, id, traceID, parentID, startTime, endTime, observationType string) (langfuseOTLPSpan, error) {
	start, err := langfuseUnixNano(startTime)
	if err != nil {
		return langfuseOTLPSpan{}, err
	}
	if endTime == "" {
		endTime = startTime
	}
	end, err := langfuseUnixNano(endTime)
	if err != nil {
		return langfuseOTLPSpan{}, err
	}
	span := langfuseOTLPSpan{
		TraceID:           langfuseHashID(traceID, 16),
		SpanID:            langfuseHashID(id, 8),
		Name:              name,
		Kind:              1,
		StartTimeUnixNano: start,
		EndTimeUnixNano:   end,
		Attributes:        []langfuseOTLPAttribute{langfuseStringAttribute("langfuse.observation.type", observationType)},
	}
	if parentID != "" {
		span.ParentSpanID = langfuseHashID(parentID, 8)
	}
	return span, nil
}

func langfuseTraceAttributes(trace LangfuseTrace) []langfuseOTLPAttribute {
	attrs := make([]langfuseOTLPAttribute, 0, 3+len(trace.Metadata))
	appendLangfuseStringAttribute(&attrs, "langfuse.trace.name", trace.Name)
	appendLangfuseStringAttribute(&attrs, "user.id", trace.UserID)
	appendLangfuseStringAttribute(&attrs, "session.id", trace.SessionID)
	for key, value := range trace.Metadata {
		if value == nil {
			continue
		}
		encoded, err := json.Marshal(value)
		if err == nil {
			attrs = append(attrs, langfuseStringAttribute("langfuse.trace.metadata."+key, string(encoded)))
		}
	}
	return attrs
}

func langfuseObservationAttributes(input, output interface{}, metadata map[string]interface{}) []langfuseOTLPAttribute {
	attrs := make([]langfuseOTLPAttribute, 0, 2+len(metadata))
	if input != nil {
		if encoded, err := langfuseAttributeValue(input); err == nil {
			attrs = append(attrs, langfuseStringAttribute("langfuse.observation.input", encoded))
		}
	}
	if output != nil {
		if encoded, err := langfuseAttributeValue(output); err == nil {
			attrs = append(attrs, langfuseStringAttribute("langfuse.observation.output", encoded))
		}
	}
	for key, value := range metadata {
		if value == nil {
			continue
		}
		encoded, err := json.Marshal(value)
		if err == nil {
			attrs = append(attrs, langfuseStringAttribute("langfuse.observation.metadata."+key, string(encoded)))
		}
	}
	return attrs
}

func langfuseAttributeValue(value interface{}) (string, error) {
	if text, ok := value.(string); ok {
		return text, nil
	}
	encoded, err := json.Marshal(value)
	return string(encoded), err
}

func langfuseStringAttribute(key, value string) langfuseOTLPAttribute {
	attribute := langfuseOTLPAttribute{Key: key}
	attribute.Value.StringValue = value
	return attribute
}

func appendLangfuseStringAttribute(attrs *[]langfuseOTLPAttribute, key, value string) {
	if value != "" {
		*attrs = append(*attrs, langfuseStringAttribute(key, value))
	}
}

func langfuseUnixNano(value string) (string, error) {
	parsed, err := time.Parse(time.RFC3339Nano, value)
	if err != nil {
		return "", fmt.Errorf("langfuse: invalid timestamp %q: %w", value, err)
	}
	return fmt.Sprintf("%d", parsed.UnixNano()), nil
}

func langfuseHashID(value string, size int) string {
	digest := sha256.Sum256([]byte(value))
	return hex.EncodeToString(digest[:size])
}

func langfuseOTLPBody(span langfuseOTLPSpan) []byte {
	request := langfuseOTLPRequest{ResourceSpans: []langfuseOTLPResourceSpans{{}}}
	request.ResourceSpans[0].Resource.Attributes = []langfuseOTLPAttribute{
		langfuseStringAttribute("service.name", "ragflow"),
	}
	request.ResourceSpans[0].ScopeSpans = []langfuseOTLPScopeSpans{{Spans: []langfuseOTLPSpan{span}}}
	request.ResourceSpans[0].ScopeSpans[0].Scope.Name = "ragflow"
	body, _ := json.Marshal(request)
	return body
}

func basicAuth(public, secret string) string {
	return "Basic " + base64.StdEncoding.EncodeToString([]byte(public+":"+secret))
}

// ErrLangfuseUnauthorized indicates the Langfuse credentials were rejected
var ErrLangfuseUnauthorized = errors.New("langfuse: unauthorized")

type LangfuseAPIError struct {
	StatusCode int
	Body       string
}

func (e *LangfuseAPIError) Error() string {
	if e.Body == "" {
		return fmt.Sprintf("langfuse: unexpected status %d", e.StatusCode)
	}
	return fmt.Sprintf("langfuse: unexpected status %d: %s", e.StatusCode, e.Body)
}

func IsLangfuseAPIError(err error) bool {
	var apiErr *LangfuseAPIError
	return errors.As(err, &apiErr)
}

// langfuseProjectsResponse mirrors the body of GET /api/public/projects.
type langfuseProjectsResponse struct {
	Data []struct {
		ID   string `json:"id"`
		Name string `json:"name"`
	} `json:"data"`
}

// GetProject calls GET {host}/api/public/projects and returns the first
// project's id and name.
func (c *LangfuseClient) GetProject(ctx context.Context) (string, string, error) {
	if c == nil {
		return "", "", fmt.Errorf("nil langfuse client")
	}

	url := strings.TrimRight(c.Host, "/") + "/api/public/projects"
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return "", "", err
	}
	req.Header.Set("Authorization", basicAuth(c.PublicKey, c.SecretKey))

	// per tenant by an operator (see entity.TenantLangfuse), not by
	// the requesting user.
	// codeql[go/request-forgery] False positive: c.Host is configured
	res, err := c.HTTP.Do(req)
	if err != nil {
		return "", "", err
	}
	defer res.Body.Close()

	if res.StatusCode == http.StatusUnauthorized || res.StatusCode == http.StatusForbidden {
		return "", "", ErrLangfuseUnauthorized
	}
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		body, _ := io.ReadAll(res.Body)
		return "", "", &LangfuseAPIError{StatusCode: res.StatusCode, Body: string(body)}
	}

	body, err := io.ReadAll(res.Body)
	if err != nil {
		return "", "", err
	}

	var parsed langfuseProjectsResponse
	if err := json.Unmarshal(body, &parsed); err != nil {
		return "", "", err
	}
	if len(parsed.Data) == 0 {
		return "", "", fmt.Errorf("langfuse: no project found")
	}
	return parsed.Data[0].ID, parsed.Data[0].Name, nil
}

// AuthCheck verifies the credentials are valid, mirroring the Python langfuse
// SDK's auth_check(). It returns (false, nil) when the credentials are
// rejected, and (false, err) for transport/remote errors.
func (c *LangfuseClient) AuthCheck(ctx context.Context) (bool, error) {
	_, _, err := c.GetProject(ctx)
	if err != nil {
		if errors.Is(err, ErrLangfuseUnauthorized) {
			return false, nil
		}
		return false, err
	}
	return true, nil
}
