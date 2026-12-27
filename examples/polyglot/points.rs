fn points(yen: u32) -> u32 {
    yen / 100
}

fn main() {
    let reward = points(5400);
    println!("{reward}");
}
