GET {{base_url}}/
traceparent: {{traceparent}}
HTTP 200
[Asserts]
jsonpath "$.shop" exists
jsonpath "$.menu" includes "coffee"

# Follow the call from API through inventory to quotes and pricing.
GET {{base_url}}/menu/tea
traceparent: {{traceparent}}
HTTP 200
[Asserts]
jsonpath "$.item" == "tea"
jsonpath "$.cents" == 350

POST {{base_url}}/orders/coffee
traceparent: {{traceparent}}
HTTP 201
[Captures]
order_id: jsonpath "$.id"
[Asserts]
jsonpath "$.item" == "coffee"
jsonpath "$.cents" == 450

# The KV receipt and SQLite ledger should refer to the same order.
GET {{base_url}}/orders/latest
traceparent: {{traceparent}}
HTTP 200
[Asserts]
jsonpath "$.id" == {{order_id}}

GET {{base_url}}/orders
traceparent: {{traceparent}}
HTTP 200
[Asserts]
jsonpath "$[0].id" == {{order_id}}
jsonpath "$[0].item" == "coffee"

GET {{base_url}}/menu/unknown
traceparent: {{traceparent}}
HTTP 404
[Asserts]
jsonpath "$.error" == "Unknown drink"
