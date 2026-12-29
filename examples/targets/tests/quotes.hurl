# The local Spin runtime serves the quote through the private pricing service.
GET {{base_url}}/tea
traceparent: {{traceparent}}
HTTP 200
[Asserts]
jsonpath "$.item" == "tea"
jsonpath "$.cents" == 350

GET {{base_url}}/coffee
traceparent: {{traceparent}}
HTTP 200
[Asserts]
jsonpath "$.item" == "coffee"
jsonpath "$.cents" == 450

# Pricing accepts internal requests only.
GET {{base_url}}/price/tea
traceparent: {{traceparent}}
HTTP 404
