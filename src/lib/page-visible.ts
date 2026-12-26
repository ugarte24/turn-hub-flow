/** True si la pestaña está a la vista. En el servidor se considera visible. */
export function isPageVisible(): boolean {
  if (typeof document === "undefined") return true;
  return document.visibilityState !== "hidden";
}
