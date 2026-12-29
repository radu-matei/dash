package otel

import (
	"encoding/json"
	"slices"
	"testing"

	metricspb "go.opentelemetry.io/proto/otlp/metrics/v1"
)

func TestHistogramMeanIncludesObservationCount(t *testing.T) {
	r := NewMetricsReceiver(10, "")
	sum := 42.0
	r.ingest(&metricspb.Metric{Name: "explicit", Data: &metricspb.Metric_Histogram{
		Histogram: &metricspb.Histogram{DataPoints: []*metricspb.HistogramDataPoint{
			{TimeUnixNano: 1, Count: 3, Sum: &sum},
			{TimeUnixNano: 2, Count: 0},
		}},
	}})
	r.ingest(&metricspb.Metric{Name: "exponential", Data: &metricspb.Metric_ExponentialHistogram{
		ExponentialHistogram: &metricspb.ExponentialHistogram{DataPoints: []*metricspb.ExponentialHistogramDataPoint{
			{TimeUnixNano: 1, Count: 6, Sum: &sum},
		}},
	}})
	r.ingest(&metricspb.Metric{Name: "counter", Data: &metricspb.Metric_Sum{
		Sum: &metricspb.Sum{IsMonotonic: true, DataPoints: []*metricspb.NumberDataPoint{{TimeUnixNano: 1}}},
	}})
	series := r.Series()
	for _, tt := range []struct {
		name  string
		idx   int
		mean  float64
		count string
	}{
		{"explicit", 0, 14, "3"},
		{"explicit", 1, 0, "0"},
		{"exponential", 0, 7, "6"},
		{"counter", 0, 0, ""},
	} {
		point := series[tt.name].Points[tt.idx]
		data, err := json.Marshal(point)
		if err != nil {
			t.Fatal(err)
		}
		var fields map[string]json.RawMessage
		if err := json.Unmarshal(data, &fields); err != nil {
			t.Fatal(err)
		}
		if point.Value != tt.mean || string(fields["count"]) != tt.count {
			t.Errorf("%s point %d: got %s, want value %v and count %q", tt.name, tt.idx, data, tt.mean, tt.count)
		}
	}
}

func TestRetainWholeMetricExports(t *testing.T) {
	for _, tt := range []struct {
		name    string
		limit   int
		exports [][]uint64
		want    []int64
	}{
		{"exact boundary", 4, [][]uint64{{1, 1}, {2, 2}, {3, 3}}, []int64{2, 2, 3, 3}},
		{"partial oldest", 5, [][]uint64{{1, 1}, {2, 2}, {3, 3}}, []int64{2, 2, 3, 3}},
		{"interleaved timestamps", 3, [][]uint64{{1, 2, 1, 2}}, []int64{2, 2}},
		{"late arrival", 3, [][]uint64{{2, 2}, {1, 1}}, []int64{2, 2}},
		{"oversized latest", 2, [][]uint64{{1}, {2, 2, 2}}, []int64{2, 2}},
		{"evict oversized", 2, [][]uint64{{1, 1, 1}, {2}}, []int64{2}},
		{"zero limit", 0, [][]uint64{{1}}, nil},
	} {
		t.Run(tt.name, func(t *testing.T) {
			r := NewMetricsReceiver(tt.limit, "")
			for _, timestamps := range tt.exports {
				gauge := &metricspb.Gauge{}
				for _, timestamp := range timestamps {
					gauge.DataPoints = append(gauge.DataPoints, &metricspb.NumberDataPoint{TimeUnixNano: timestamp})
				}
				r.ingest(&metricspb.Metric{Name: "gauge", Data: &metricspb.Metric_Gauge{Gauge: gauge}})
			}
			var got []int64
			for _, p := range r.Series()["gauge"].Points {
				got = append(got, p.Timestamp.UnixNano())
			}
			if !slices.Equal(got, tt.want) {
				t.Fatalf("retained timestamps %v, want %v", got, tt.want)
			}
		})
	}
}
