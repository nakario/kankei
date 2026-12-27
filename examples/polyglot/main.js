import { currency as yen } from "./format.js";

export function receipt(total) {
  return yen(total);
}
