use spin_sdk::http::body::IncomingBodyExt;
use spin_sdk::{
    http::{Request, Response, StatusCode, send},
    http_service,
    key_value::Store,
    time::sleep,
};
use std::time::Duration;

#[http_service]
async fn quote(req: Request) -> anyhow::Result<http::Response<String>> {
    let path = req.uri().path();
    let item = path.rsplit('/').next().unwrap_or("");
    let item = if item.is_empty() { "tea" } else { item };
    let price = match item {
        "tea" => 350,
        "coffee" => 450,
        "cocoa" => 500,
        _ => {
            return Ok(http::Response::builder()
                .status(404)
                .body("Try /tea, /coffee or /cocoa".into())?);
        }
    };
    let store = Store::open_default().await?;
    if path.starts_with("/price/") {
        // Simulate an upstream price lookup.
        sleep(Duration::from_millis(if item == "coffee" {
            120
        } else {
            40
        }))
        .await;
        let cents = price.to_string();
        store
            .set(&format!("price/{item}"), cents.as_bytes())
            .await?;
        return Ok(http::Response::builder().body(cents)?);
    }

    let response: Response = send(
        http::Request::get(format!("http://pricing.spin.internal/price/{item}"))
            .body(String::new())?,
    )
    .await?;
    anyhow::ensure!(response.status() == StatusCode::OK, "pricing failed");
    let price = response.into_body().bytes().await?;
    let cents = std::str::from_utf8(&price)?.parse::<u32>()?;
    let quote = format!(r#"{{"item":"{item}","cents":{cents}}}"#);
    store
        .set(&format!("quote/{item}"), quote.as_bytes())
        .await?;
    Ok(http::Response::builder()
        .header("content-type", "application/json")
        .body(quote)?)
}
