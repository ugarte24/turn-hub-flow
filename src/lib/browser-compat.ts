/** Internet Explorer no puede correr el operador moderno. Chrome 109 (último de Windows 7) sí. */
export function isLegacyBrowser(): boolean {
  if (typeof navigator === "undefined") return false;
  return /MSIE |Trident\//i.test(navigator.userAgent);
}

export function authErrorMessage(error: { message?: string } | null | undefined): string {
  const msg = (error?.message ?? "").toLowerCase();
  if (!msg) return "No se pudo iniciar sesión";
  if (msg.includes("failed to fetch") || msg.includes("network") || msg.includes("fetch")) {
    return "Sin conexión con el servidor. Revisá internet e intentá de nuevo.";
  }
  if (msg.includes("invalid login") || msg.includes("invalid credentials")) {
    return "Correo o contraseña incorrectos";
  }
  if (msg.includes("email not confirmed")) {
    return "La cuenta aún no está confirmada. Pedile al administrador que la active.";
  }
  return error?.message ?? "No se pudo iniciar sesión";
}
