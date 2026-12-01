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
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
	"time"
)

func TestLangfuseClientPostGenerationUsesCompleteOTLPSpan(t *testing.T) {
	var mu sync.Mutex
	var requests []langfuseOTLPRequest
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/public/otel/v1/traces" {
			t.Errorf("unexpected path: %s", r.URL.Path)
		}
		if r.Header.Get("x-langfuse-ingestion-version") != "4" {
			t.Errorf("unexpected ingestion version: %s", r.Header.Get("x-langfuse-ingestion-version"))
		}
		if r.Header.Get("Authorization") != basicAuth("pk-test", "sk-test") {
			t.Errorf("unexpected authorization header")
		}
		var request langfuseOTLPRequest
		if err := json.NewDecoder(r.Body).Decode(&request); err != nil {
			t.Errorf("decode request: %v", err)
		}
		mu.Lock()
		requests = append(requests, request)
		mu.Unlock()
		w.WriteHeader(http.StatusOK)
	}))
	defer server.Close()

	client := NewLangfuseClient(server.URL+"/", "pk-test", "sk-test")
	if err := client.PostTrace(t.Context(), LangfuseTrace{
		ID:        "trace-1",
		Name:      "openai_chat",
		UserID:    "tenant-1",
		SessionID: "chat-1",
		Metadata:  map[string]interface{}{"stream": true, "kb_count": 2},
		Timestamp: "2026-11-24T10:00:00Z",
	}); err != nil {
		t.Fatalf("post trace: %v", err)
	}
	if err := client.PostGeneration(t.Context(), LangfuseGeneration{
		ID:        "gen-1",
		TraceID:   "trace-1",
		Name:      "chat",
		Model:     "test-model",
		StartTime: "2026-11-24T10:00:01Z",
		EndTime:   "2026-11-24T10:00:03Z",
		Input:     map[string]interface{}{"prompt": "hello"},
		Output:    "world",
		Usage:     &LangfuseUsage{PromptTokens: 4, CompletionTokens: 2, TotalTokens: 6},
	}); err != nil {
		t.Fatalf("post generation: %v", err)
	}
	shutdownCtx, cancel := context.WithTimeout(t.Context(), 2*time.Second)
	defer cancel()
	if err := client.Shutdown(shutdownCtx); err != nil {
		t.Fatalf("shutdown: %v", err)
	}

	mu.Lock()
	defer mu.Unlock()
	if len(requests) != 1 {
		t.Fatalf("expected one complete span request, got %d", len(requests))
	}
	resourceSpans := requests[0].ResourceSpans
	if len(resourceSpans) != 1 || len(resourceSpans[0].ScopeSpans) != 1 || len(resourceSpans[0].ScopeSpans[0].Spans) != 1 {
		t.Fatalf("unexpected OTLP structure: %+v", requests[0])
	}
	span := resourceSpans[0].ScopeSpans[0].Spans[0]
	if span.ParentSpanID != "" {
		t.Fatalf("generation should be the root observation, got parent %q", span.ParentSpanID)
	}
	if len(span.TraceID) != 32 || len(span.SpanID) != 16 {
		t.Fatalf("invalid OTLP IDs: trace=%q span=%q", span.TraceID, span.SpanID)
	}
	if _, err := hex.DecodeString(span.TraceID); err != nil {
		t.Fatalf("trace ID is not hex: %v", err)
	}
	if _, err := hex.DecodeString(span.SpanID); err != nil {
		t.Fatalf("span ID is not hex: %v", err)
	}
	if span.StartTimeUnixNano != "1795514401000000000" || span.EndTimeUnixNano != "1795514403000000000" {
		t.Fatalf("unexpected timestamps: %+v", span)
	}
	attrs := make(map[string]string)
	for _, attribute := range span.Attributes {
		attrs[attribute.Key] = attribute.Value.StringValue
	}
	for key, expected := range map[string]string{
		"langfuse.observation.type":          "generation",
		"langfuse.trace.name":                "openai_chat",
		"user.id":                            "tenant-1",
		"session.id":                         "chat-1",
		"langfuse.trace.metadata.stream":     "true",
		"langfuse.trace.metadata.kb_count":   "2",
		"langfuse.observation.model.name":    "test-model",
		"langfuse.observation.output":        "world",
		"langfuse.observation.usage_details": `{"input":4,"output":2,"total":6}`,
	} {
		if attrs[key] != expected {
			t.Errorf("attribute %s: expected %q, got %q", key, expected, attrs[key])
		}
	}
	var input map[string]string
	if err := json.Unmarshal([]byte(attrs["langfuse.observation.input"]), &input); err != nil {
		t.Fatalf("decode input: %v", err)
	}
	if input["prompt"] != "hello" {
		t.Fatalf("unexpected input: %+v", input)
	}
}

func TestLangfuseClientShutdownFlushesTraceWithoutGeneration(t *testing.T) {
	var mu sync.Mutex
	var requests []langfuseOTLPRequest
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var request langfuseOTLPRequest
		if err := json.NewDecoder(r.Body).Decode(&request); err != nil {
			t.Errorf("decode request: %v", err)
		}
		mu.Lock()
		requests = append(requests, request)
		mu.Unlock()
		w.WriteHeader(http.StatusOK)
	}))
	defer server.Close()

	client := NewLangfuseClient(server.URL, "pk-test", "sk-test")
	if err := client.PostTrace(t.Context(), LangfuseTrace{
		ID:        "trace-only",
		Name:      "openai_chat",
		Timestamp: "2026-11-24T10:00:00Z",
	}); err != nil {
		t.Fatalf("post trace: %v", err)
	}
	shutdownCtx, cancel := context.WithTimeout(t.Context(), 2*time.Second)
	defer cancel()
	if err := client.Shutdown(shutdownCtx); err != nil {
		t.Fatalf("shutdown: %v", err)
	}
	mu.Lock()
	defer mu.Unlock()
	if len(requests) != 1 {
		t.Fatalf("expected one fallback span request, got %d", len(requests))
	}
	span := requests[0].ResourceSpans[0].ScopeSpans[0].Spans[0]
	if span.Name != "openai_chat" || span.Attributes[0].Value.StringValue != "span" {
		t.Fatalf("unexpected fallback span: %+v", span)
	}
}
