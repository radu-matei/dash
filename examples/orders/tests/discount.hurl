# Two teas cost full price. Three cocoas get the 10% volume discount.
POST {{base_url}}/orders/tea/2
traceparent: {{traceparent}}
HTTP 201
[Asserts]
jsonpath "$.quantity" == 2
jsonpath "$.cents" == 700

POST {{base_url}}/orders/cocoa/3
traceparent: {{traceparent}}
HTTP 201
[Captures]
order_id: jsonpath "$.id"
[Asserts]
jsonpath "$.quantity" == 3
jsonpath "$.cents" == 1350

GET {{base_url}}/orders/latest
traceparent: {{traceparent}}
HTTP 200
[Asserts]
jsonpath "$.id" == {{order_id}}
jsonpath "$.cents" == 1350

GET {{base_url}}/orders
traceparent: {{traceparent}}
HTTP 200
[Asserts]
jsonpath "$[0].id" == {{order_id}}
jsonpath "$[0].quantity" == 3
jsonpath "$[0].cents" == 1350

GET {{base_url}}/usage
traceparent: {{traceparent}}
HTTP 200
[Asserts]
jsonpath "$[*].ingredient" includes "tea leaves"
jsonpath "$[*].ingredient" includes "milk"

POST {{base_url}}/orders/coffee/0
traceparent: {{traceparent}}
HTTP 400
