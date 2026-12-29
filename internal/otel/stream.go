package otel

import "context"

const maxDelta = 512

// SpanBatch replaces the consumer's window on reset. Otherwise the consumer
// appends Spans, keeping only the newest Limit entries.
type SpanBatch struct {
	Reset bool   `json:"reset"`
	Limit int    `json:"limit"`
	Spans []Span `json:"spans"`
}

// StreamSpans sends a snapshot (even when empty), then completed spans in
// receiver order. A slow reader never blocks ingestion or needs its own queue.
// After falling behind retention it simply receives another snapshot.
func (r *Receiver) StreamSpans(ctx context.Context, send func(SpanBatch) error) {
	var cursor uint64
	for first := true; ctx.Err() == nil; first = false {
		// Copy and subscribe under the same lock so exports arriving during a
		// write cannot fall between the snapshot and the first notification.
		r.mu.Lock()
		oldest := r.total - uint64(len(r.spans))
		reset := first || cursor < oldest
		if reset {
			cursor = oldest
		}
		pending := r.spans[cursor-oldest:]
		if !reset && len(pending) > maxDelta {
			pending = pending[:maxDelta]
		}
		batch := make([]Span, len(pending))
		copy(batch, pending)
		cursor += uint64(len(batch))
		var wait chan struct{}
		if cursor == r.total {
			if r.changed == nil {
				r.changed = make(chan struct{})
			}
			wait = r.changed
		}
		r.mu.Unlock()

		if err := send(SpanBatch{Reset: reset, Limit: maxSpans, Spans: batch}); err != nil {
			return
		}
		if wait != nil {
			select {
			case <-ctx.Done():
				return
			case <-wait:
			}
		}
	}
}
