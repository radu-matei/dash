use spin_sdk::{key_value::Store, redis_component};

#[redis_component]
fn subscriber(message: Vec<u8>) -> anyhow::Result<()> {
    std::str::from_utf8(&message)?;
    Store::open_default()?.set("latest", &message)?;
    println!("Saved the latest message ({} bytes)", message.len());
    Ok(())
}
