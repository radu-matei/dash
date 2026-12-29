GET {{base_url}}/
traceparent: {{traceparent}}
HTTP 200
[Asserts]
body contains "dash.messages"

GET {{base_url}}/latest
traceparent: {{traceparent}}
HTTP *
[Asserts]
status >= 200
status < 300
header "Cache-Control" == "no-store"

POST {{base_url}}/latest
traceparent: {{traceparent}}
HTTP 405
Allow: GET
