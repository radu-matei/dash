use serde_json::{Value, json};
use spin_sdk::{
    http::{self, Method, Request, Response},
    http_component,
    key_value::Store,
    variables,
};

#[http_component]
async fn api(req: Request) -> anyhow::Result<Response> {
    let path = req.path();
    println!("api {:?} {path}", req.method());
    let mut response = match (req.method(), path) {
        (Method::Get, "/orders/latest") => match Store::open_default()?.get("latest-receipt")? {
            Some(receipt) => Response::new(200, receipt),
            None => Response::new(404, r#"{"error":"No orders yet"}"#),
        },
        (method, _) => {
            let url = format!("http://inventory.spin.internal{path}");
            let res: Response = http::send(Request::new(method.clone(), url)).await?;
            match (*res.status(), path) {
                (200, "/") => {
                    let menu: Value = serde_json::from_slice(res.body())?;
                    let shop = variables::get("shop_name")?;
                    Response::new(200, json!({"shop":shop,"menu":menu}).to_string())
                }
                (201, _) => {
                    Store::open_default()?.set("latest-receipt", res.body())?;
                    res
                }
                _ => res,
            }
        }
    };
    response.set_header("content-type", "application/json");
    Ok(response)
}
