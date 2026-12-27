export async function fetchTotal() {
  const response = await fetch("/total");
  if (!response.ok) throw new Error("Checkout unavailable");
  return (await response.json()).total;
}

export async function summary() {
  return "¥" + (await fetchTotal()).toLocaleString("ja-JP");
}
