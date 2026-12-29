use spin_sdk::{
    http::{Method, Request, Response},
    http_component,
    key_value::Store,
};

#[http_component]
fn inbox(req: Request) -> anyhow::Result<Response> {
    if req.method() != &Method::Get {
        let mut response = Response::new(405, ());
        response.set_header("allow", "GET");
        return Ok(response);
    }
    let mut response = match req.path() {
        "/" => Response::new(
            200,
            "Publish a message to dash.messages in Redis, then open /latest.\n",
        ),
        "/latest" => match Store::open_default()?.get("latest")? {
            Some(message) => Response::new(200, message),
            None => Response::new(204, ()),
        },
        _ => Response::new(404, ()),
    };
    response.set_header("content-type", "text/plain; charset=utf-8");
    response.set_header("cache-control", "no-store");
    Ok(response)
}
