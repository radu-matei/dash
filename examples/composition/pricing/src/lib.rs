wit_bindgen::generate!({ path: "../wit", world: "calculator" });

struct Pricing;

impl exports::shop::cart::pricing::Guest for Pricing {
    fn total(unit_cents: u32, quantity: u32) -> u64 {
        let subtotal = u64::from(unit_cents) * u64::from(quantity);
        // Buy three or more for 10% off, rounded down to whole cents.
        if quantity >= 3 {
            subtotal - subtotal / 10
        } else {
            subtotal
        }
    }
}

export!(Pricing);
