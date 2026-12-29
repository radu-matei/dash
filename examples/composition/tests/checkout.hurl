GET {{base_url}}/
traceparent: {{traceparent}}
HTTP 200
[Asserts]
body contains "$12.00"

# The pricing component applies a volume discount at three items.
GET {{base_url}}/3
traceparent: {{traceparent}}
HTTP 200
[Asserts]
body contains "$32.40"

GET {{base_url}}/0
traceparent: {{traceparent}}
HTTP 400
