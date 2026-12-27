package shop

func shipping(subtotal int) int {
	if subtotal >= 10000 {
		return 0
	}
	return 600
}
