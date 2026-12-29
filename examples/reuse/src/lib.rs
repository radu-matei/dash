use spin_sdk::http::body::IncomingBodyExt;
use spin_sdk::{
    http::{Request, Response, StatusCode, send},
    http_service,
    key_value::Store,
    time::sleep,
};
use std::sync::atomic::{AtomicU32, Ordering::Relaxed};
use std::time::Duration;

// These values belong to one guest instance. They reset when Spin replaces it.
static COUNT: AtomicU32 = AtomicU32::new(0);
static ACTIVE: AtomicU32 = AtomicU32::new(0);

#[http_service]
async fn quote(req: Request) -> anyhow::Result<http::Response<String>> {
    let count = COUNT.fetch_add(1, Relaxed) + 1;
    let active = ACTIVE.fetch_add(1, Relaxed) + 1;
    let result = handle(req.uri().path(), count, active).await;
    ACTIVE.fetch_sub(1, Relaxed);
    result
}

async fn handle(path: &str, count: u32, active: u32) -> anyhow::Result<http::Response<String>> {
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
    let pricing = path.starts_with("/price/");
    let stage = if pricing { "price" } else { "quote" };
    println!("{stage} {item} request={count} active={active}");
    let store = Store::open_default().await?;
    store
        .set(&format!("{stage}/{item}"), count.to_string().as_bytes())
        .await?;
    if pricing {
        sleep(Duration::from_millis(if item == "coffee" {
            120
        } else {
            40
        }))
        .await;
        return Ok(http::Response::builder()
            .header("x-price-count", count)
            .body(price.to_string())?);
    }

    // A faster second request can finish before the first sends its call.
    if item == "coffee" {
        sleep(Duration::from_millis(100)).await;
    }
    let response: Response = send(
        http::Request::get(format!("http://pricing.spin.internal/price/{item}"))
            .body(String::new())?,
    )
    .await?;
    anyhow::ensure!(response.status() == StatusCode::OK, "pricing failed");
    let worker = response.headers()["x-price-count"]
        .to_str()?
        .parse::<u32>()?;
    let price = response.into_body().bytes().await?;
    let cents = std::str::from_utf8(&price)?.parse::<u32>()?;
    Ok(http::Response::builder()
        .header("content-type", "application/json")
        .body(format!(r#"{{"item":"{item}","cents":{cents},"quoteRequest":{count},"priceRequest":{worker},"activeAtStart":{active}}}"#))?)
}
