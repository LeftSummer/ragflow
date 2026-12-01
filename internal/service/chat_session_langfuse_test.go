package service

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"ragflow/internal/dao"
	"ragflow/internal/entity"
	"ragflow/internal/permission"

	"github.com/glebarez/sqlite"
	"gorm.io/gorm"
)

type langfuseCapturePipeline struct {
	ctx    context.Context
	result <-chan AsyncChatResult
}

func (p *langfuseCapturePipeline) AsyncChat(ctx context.Context, _ *entity.Chat, _ []map[string]interface{}, _ bool, _ map[string]interface{}) (<-chan AsyncChatResult, error) {
	p.ctx = ctx
	client, _ := ctx.Value(langfuseCtxKey).(*LangfuseClient)
	if client != nil {
		traceID := strings.Repeat("a", 32)
		now := time.Now().UTC().Format(time.RFC3339Nano)
		if err := client.PostTrace(ctx, LangfuseTrace{ID: traceID, Name: "chat", Timestamp: now}); err != nil {
			return nil, err
		}
		if err := client.PostGeneration(ctx, LangfuseGeneration{ID: strings.Repeat("b", 16), TraceID: traceID, Name: "chat", Model: "model@factory", StartTime: now, EndTime: now, Output: "traced answer"}); err != nil {
			return nil, err
		}
	}
	return p.result, nil
}

func TestChatCompletionsInstrumentsTenantLangfuse(t *testing.T) {
	type capturedRequest struct {
		path          string
		version       string
		authorization string
		body          string
	}
	received := make(chan capturedRequest, 1)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		received <- capturedRequest{
			path:          r.URL.Path,
			version:       r.Header.Get("x-langfuse-ingestion-version"),
			authorization: r.Header.Get("Authorization"),
			body:          string(body),
		}
		w.WriteHeader(http.StatusOK)
	}))
	defer server.Close()

	db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{TranslateError: true})
	if err != nil {
		t.Fatal(err)
	}
	if err := db.AutoMigrate(&entity.TenantLangfuse{}); err != nil {
		t.Fatal(err)
	}
	if err := db.Create(&entity.TenantLangfuse{
		TenantID: "user-1", Host: server.URL, PublicKey: "pk-test", SecretKey: "sk-test",
	}).Error; err != nil {
		t.Fatal(err)
	}
	oldDB := dao.DB
	dao.DB = db
	t.Cleanup(func() { dao.DB = oldDB })

	store := newFakeSessionStore()
	store.dialogs["chat-1"] = &entity.Chat{ID: "chat-1", TenantID: "user-1", LLMID: "model@factory"}
	store.dialogExists["user-1|chat-1"] = true
	pipeline := &langfuseCapturePipeline{result: makeResultChan(AsyncChatResult{
		Answer: "traced answer",
		Usage:  &TurnUsage{PromptTokens: 3, CompletionTokens: 2, TotalTokens: 5},
		Final:  true,
	})}
	svc := &ChatSessionService{chatSessionDAO: store, permissionChecker: store, pipeline: pipeline}
	ctx := permission.WithIdentity(t.Context(), "user-1", "user-1")
	if _, err := svc.ChatCompletions(ctx, "chat-1", "", []map[string]interface{}{{"role": "user", "content": "trace this"}}, "", nil, "", nil, map[string]interface{}{"store_history_messages": false}, false, false, nil); err != nil {
		t.Fatal(err)
	}
	if pipeline.ctx == nil || pipeline.ctx.Value(langfuseCtxKey) == nil {
		t.Fatal("pipeline did not receive a Langfuse client")
	}

	select {
	case request := <-received:
		if request.path != "/api/public/otel/v1/traces" || request.version != "4" {
			t.Fatalf("unexpected OTLP request: %+v", request)
		}
		if request.authorization == "" {
			t.Fatal("missing OTLP authorization")
		}
		if !strings.Contains(request.body, "traced answer") || !strings.Contains(request.body, "model@factory") {
			t.Fatalf("generation payload missing answer or model: %s", request.body)
		}
	default:
		t.Fatal("chat completion did not flush a Langfuse generation")
	}
}
