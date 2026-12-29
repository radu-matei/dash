use spin_sdk::http::{IntoResponse, Request, StatusCode};
use spin_sdk::http_service;

wit_bindgen::generate!({ world: "checkout" });

#[http_service]
async fn checkout(request: Request) -> impl IntoResponse {
    let path = request.uri().path().trim_matches('/');
    let quantity = if path.is_empty() {
        Some(1)
    } else {
        path.parse::<u32>().ok()
    };
    let Some(quantity @ 1..) = quantity else {
        return (
            StatusCode::BAD_REQUEST,
            "Use a positive quantity, for example /3.\n".to_owned(),
        );
    };

    let cents = shop::cart::pricing::total(1200, quantity);
    let total = format!("${}.{:02}", cents / 100, cents % 100);
    (
        StatusCode::OK,
        format!("Quantity: {quantity}\nTotal: {total}\n"),
    )
}
