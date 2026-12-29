package server

import (
	"encoding/json"
	"net/http"

	"github.com/spinframework/dash/internal/otel"
)

// Every connection starts with the current retention window. This also covers
// EventSource reconnects after a dashboard restart with a new receiver.
func traceStreamHandler(recv *otel.Receiver) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("X-Accel-Buffering", "no")
		controller := http.NewResponseController(w)
		recv.StreamSpans(r.Context(), func(batch otel.SpanBatch) error {
			data, err := json.Marshal(batch)
			if err != nil {
				return err
			}
			if _, err := w.Write([]byte("data: ")); err != nil {
				return err
			}
			if _, err := w.Write(append(data, '\n', '\n')); err != nil {
				return err
			}
			return controller.Flush()
		})
	}
}
