import { Haptics } from "nsh/mobile";
import { isMobile } from "./surface";

export function hapticSelection(): void {
  if (isMobile()) Haptics.selection();
}

export function hapticImpact(): void {
  if (isMobile()) Haptics.impact("light");
}

export function hapticResult(success: boolean): void {
  if (isMobile()) Haptics.notification(success ? "success" : "error");
}
