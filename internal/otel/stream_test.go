package otel

import (
	"context"
	"fmt"
	"testing"
	"time"
)

func TestStreamSpansDuringSnapshot(t *testing.T) {
	r := NewReceiver("")
	r.RecordSpan(Span{Name: "first"})
	ctx, cancel := context.WithTimeout(t.Context(), 3*time.Second)
	defer cancel()
	next := 0
	r.StreamSpans(ctx, func(b SpanBatch) error {
		if b.Limit != maxSpans {
			t.Fatalf("unexpected limit %d", b.Limit)
		}
		if b.Reset {
			if next != 0 || len(b.Spans) != 1 || b.Spans[0].Name != "first" {
				t.Fatal("expected a single initial snapshot")
			}
			// Writes while the snapshot is still being sent must neither block
			// the receiver nor get lost before the reader starts waiting.
			spans := make([]Span, maxDelta+1)
			for i := range spans {
				spans[i].Name = fmt.Sprint(i)
			}
			r.recordSpans(spans)
			r.RecordSpan(Span{Name: fmt.Sprint(len(spans))})
			return nil
		}
		if len(b.Spans) == 0 || len(b.Spans) > maxDelta {
			t.Fatalf("unexpected delta size %d", len(b.Spans))
		}
		for _, span := range b.Spans {
			if span.Name != fmt.Sprint(next) {
				t.Fatalf("got span %q, want %d", span.Name, next)
			}
			next++
		}
		if next == maxDelta+2 {
			cancel()
		}
		return nil
	})
	if next != maxDelta+2 {
		t.Fatalf("received %d spans", next)
	}
}

func TestStreamSpansOverrun(t *testing.T) {
	r := NewReceiver("")
	ctx, cancel := context.WithTimeout(t.Context(), 3*time.Second)
	defer cancel()
	n := 0
	r.StreamSpans(ctx, func(b SpanBatch) error {
		n++
		switch n {
		case 1:
			if !b.Reset || b.Spans == nil || len(b.Spans) != 0 {
				t.Fatalf("expected empty snapshot, got %+v", b)
			}
			burst := make([]Span, maxSpans+2)
			burst[2].Name = "oldest"
			burst[len(burst)-1].Name = "newest"
			r.recordSpans(burst)
		case 2:
			if !b.Reset || len(b.Spans) != maxSpans || b.Spans[0].Name != "oldest" || b.Spans[maxSpans-1].Name != "newest" {
				t.Fatalf("expected fresh retention window, got reset=%t size=%d", b.Reset, len(b.Spans))
			}
			r.RecordSpan(Span{Name: "one more"})
		case 3:
			if b.Reset || len(b.Spans) != 1 || b.Spans[0].Name != "one more" {
				t.Fatalf("expected delta, got reset=%t size=%d", b.Reset, len(b.Spans))
			}
			cancel()
		}
		return nil
	})
	if n != 3 {
		t.Fatalf("received %d updates", n)
	}
}
