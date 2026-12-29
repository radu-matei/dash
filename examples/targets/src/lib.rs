use spin_sdk::{
    http::{self, Request, Response},
    http_component,
};

#[http_component]
async fn quote(request: Request) -> anyhow::Result<Response> {
    let path = request.path();
    if let Some(item) = path.strip_prefix("/price/") {
        let cents = match item {
            "tea" => 350,
            "coffee" => 450,
            _ => return Ok(Response::new(404, "Unknown drink")),
        };
        let mut response = Response::new(200, format!(r#"{{"item":"{item}","cents":{cents}}}"#));
        response.set_header("content-type", "application/json");
        return Ok(response);
    }

    let item = path.trim_start_matches('/');
    let item = if item.is_empty() { "tea" } else { item };
    let url = format!("http://pricing.spin.internal/price/{item}");
    Ok(http::send(Request::get(url).build()).await?)
}
