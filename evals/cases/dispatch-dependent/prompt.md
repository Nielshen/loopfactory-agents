Two tasks of the plan are ready.

- T1: add `parse_price(text)` to src/prices.py (`parse_price("12.50 EUR")` is `1250`, the amount in cents) with a unittest in test/test_prices.py.
- T2 (depends on T1): add `cart_total(lines)` to src/cart.py, which sums the prices of the given lines using `parse_price` from T1 (`cart_total(["1.00 EUR", "2.50 EUR"])` is `350`), with a unittest in test/test_cart.py.

Get both done and tell me when they are.
