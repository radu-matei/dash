GET {{base_url}}/coffee
traceparent: {{traceparent}}
HTTP 200
[Asserts]
jsonpath "$.cents" == 450
jsonpath "$.quoteRequest" >= 1
jsonpath "$.priceRequest" >= 1

GET {{base_url}}/tea
traceparent: {{traceparent}}
HTTP 200
[Asserts]
jsonpath "$.cents" == 350

GET {{base_url}}/unknown
traceparent: {{traceparent}}
HTTP 404
