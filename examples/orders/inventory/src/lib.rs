use anyhow::Context;
use serde_json::{Value, json};
use spin_sdk::{
    http::{self, Method, Request, Response},
    http_component,
    sqlite3::{Connection, Value as Sql},
    wit_bindgen,
};

wit_bindgen::generate!({ path: "../../composition/wit", world: "checkout" });

fn database() -> anyhow::Result<Connection> {
    let db = Connection::open_default()?;
    // Keep setup statements out of subsequent request traces.
    let version = db.execute("PRAGMA user_version", &[])?;
    if version
        .rows()
        .next()
        .and_then(|r| r.get::<i64>("user_version"))
        == Some(1)
    {
        return Ok(db);
    }
    for statement in [
        "CREATE TABLE IF NOT EXISTS menu (item TEXT PRIMARY KEY)",
        "INSERT OR IGNORE INTO menu VALUES ('tea'), ('coffee'), ('cocoa')",
        "CREATE TABLE IF NOT EXISTS orders (
             id INTEGER PRIMARY KEY,
             item TEXT NOT NULL REFERENCES menu(item),
             quantity INTEGER NOT NULL DEFAULT 1,
             cents INTEGER NOT NULL,
             placed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
         )",
        "CREATE TABLE IF NOT EXISTS recipes (
             item TEXT NOT NULL REFERENCES menu(item),
             ingredient TEXT NOT NULL,
             grams INTEGER NOT NULL,
             PRIMARY KEY (item, ingredient)
         )",
        "INSERT OR IGNORE INTO recipes VALUES
             ('coffee', 'espresso beans', 18), ('coffee', 'milk', 120),
             ('tea', 'tea leaves', 3), ('cocoa', 'cocoa powder', 15), ('cocoa', 'milk', 200)",
    ] {
        db.execute(statement, &[])?;
    }
    // Keep orders placed with the single-drink version of this example.
    if db
        .execute(
            "SELECT 1 FROM pragma_table_info('orders') WHERE name = 'quantity'",
            &[],
        )?
        .rows()
        .next()
        .is_none()
    {
        db.execute(
            "ALTER TABLE orders ADD COLUMN quantity INTEGER NOT NULL DEFAULT 1",
            &[],
        )?;
    }
    db.execute("PRAGMA user_version = 1", &[])?;
    Ok(db)
}

#[http_component]
async fn inventory(req: Request) -> anyhow::Result<Response> {
    let db = database()?;
    let path = req.path();
    println!("inventory {:?} {path}", req.method());
    let item = match (req.method(), path) {
        (Method::Get, "/") => {
            let rows = db.execute("SELECT item FROM menu ORDER BY item", &[])?;
            let menu: Vec<_> = rows.rows().filter_map(|r| r.get::<&str>("item")).collect();
            return Ok(Response::new(200, json!(menu).to_string()));
        }
        (Method::Get, "/orders") => {
            let rows = db.execute(
                "SELECT id, item, quantity, cents, placed_at FROM orders ORDER BY id DESC LIMIT 20",
                &[],
            )?;
            let orders: Vec<_> = rows
                .rows()
                .map(|r| {
                    json!({
                        "id": r.get::<i64>("id"), "item": r.get::<&str>("item"),
                        "quantity": r.get::<i64>("quantity"),
                        "cents": r.get::<i64>("cents"), "placedAt": r.get::<&str>("placed_at")
                    })
                })
                .collect();
            return Ok(Response::new(200, json!(orders).to_string()));
        }
        (Method::Get, "/usage") => {
            let rows = db.execute(
                "SELECT ingredient, SUM(grams * quantity) AS used
                 FROM recipes JOIN orders USING (item)
                 GROUP BY ingredient ORDER BY ingredient",
                &[],
            )?;
            let usage: Vec<_> = rows
                .rows()
                .map(|r| {
                    json!({
                        "ingredient": r.get::<&str>("ingredient"), "grams": r.get::<i64>("used")
                    })
                })
                .collect();
            return Ok(Response::new(200, json!(usage).to_string()));
        }
        (Method::Get, _) => path.strip_prefix("/menu/"),
        (Method::Post, _) => path.strip_prefix("/orders/"),
        _ => None,
    };
    let Some(item) = item else {
        return Ok(Response::new(404, r#"{"error":"Unknown endpoint"}"#));
    };
    let (item, quantity) = match (req.method(), item.split_once('/')) {
        (Method::Post, Some((item, n))) => match n.parse::<u32>() {
            Ok(n @ 1..=99) => (item, n),
            _ => {
                return Ok(Response::new(
                    400,
                    r#"{"error":"Quantity must be 1 to 99"}"#,
                ));
            }
        },
        _ => (item, 1),
    };
    let menu = db.execute(
        "SELECT item FROM menu WHERE item = ?",
        &[Sql::Text(item.into())],
    )?;
    if menu.rows().next().is_none() {
        return Ok(Response::new(404, r#"{"error":"Unknown drink"}"#));
    }
    let quote: Response =
        http::send(Request::get(format!("http://quotes.spin.internal/{item}")).build()).await?;
    anyhow::ensure!(*quote.status() == 200, "Quote unavailable");
    let price: Value = serde_json::from_slice(quote.body())?;
    if matches!(req.method(), Method::Get) {
        return Ok(quote);
    }
    let unit_cents = u32::try_from(price["cents"].as_u64().context("Missing price")?)?;
    let cents = i64::try_from(shop::cart::pricing::total(unit_cents, quantity))?;
    let result = db.execute(
        "INSERT INTO orders (item, quantity, cents) VALUES (?, ?, ?) RETURNING id",
        &[
            Sql::Text(item.into()),
            Sql::Integer(quantity.into()),
            Sql::Integer(cents),
        ],
    )?;
    let id = result
        .rows()
        .next()
        .and_then(|r| r.get::<i64>("id"))
        .context("Missing order ID")?;
    println!("order {id}: {quantity} × {item}, {cents} cents");
    Ok(Response::new(
        201,
        json!({"id":id,"item":item,"quantity":quantity,"cents":cents}).to_string(),
    ))
}
