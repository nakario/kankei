package shop

func total(subtotal int) int {
	return subtotal + shipping(subtotal)
}
