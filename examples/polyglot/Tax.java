class Tax {
    static int tax(int price) {
        return price / 10;
    }

    static int gross(int price) {
        return price + tax(price);
    }
}
