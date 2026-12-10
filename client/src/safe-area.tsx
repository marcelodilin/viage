// Substituto local do `SafeAreaTopScrim` do SDK: proteção fixa no topo para
// a área segura do aparelho (notch/barra de status), com o mesmo desenho —
// um véu da cor do cabeçalho cuja altura some no desktop.
//
// O SDK media a área segura por uma variável própria; aqui usamos direto o
// `env(safe-area-inset-top)` do navegador, que é 0 fora de aparelhos com
// notch — o comportamento é o mesmo.

import type { CSSProperties, ReactNode } from "react";

const TOP_SAFE_AREA_GRADIENT_MASK =
  "linear-gradient(to bottom, rgba(0, 0, 0, 1) 0%, rgba(0, 0, 0, 0.99) 10%, rgba(0, 0, 0, 0.96) 20%, rgba(0, 0, 0, 0.90) 30%, rgba(0, 0, 0, 0.80) 40%, rgba(0, 0, 0, 0.67) 50%, rgba(0, 0, 0, 0.52) 60%, rgba(0, 0, 0, 0.36) 70%, rgba(0, 0, 0, 0.20) 80%, rgba(0, 0, 0, 0.08) 90%, rgba(0, 0, 0, 0) 100%)";

export type SafeAreaTopScrimProps = {
  variant?: "gradient" | "solid" | "blur";
  backgroundColor?: string;
  zIndex?: number;
  className?: string;
  style?: CSSProperties;
  children?: ReactNode;
};

export function SafeAreaTopScrim({
  variant = "gradient",
  backgroundColor,
  zIndex = 40,
  className,
  style,
  children,
}: SafeAreaTopScrimProps) {
  const resolvedBackgroundColor =
    backgroundColor ?? style?.backgroundColor ?? "var(--bg)";
  const managedStyle: CSSProperties = {
    ...style,
    position: "fixed",
    top: 0,
    left: 0,
    right: 0,
    zIndex,
    pointerEvents: "none",
    height:
      variant === "gradient"
        ? "calc(env(safe-area-inset-top, 0px) + min(2rem, env(safe-area-inset-top, 0px)))"
        : "env(safe-area-inset-top, 0px)",
    backgroundColor: resolvedBackgroundColor,
  };
  if (variant === "gradient") {
    managedStyle.maskImage = TOP_SAFE_AREA_GRADIENT_MASK;
    managedStyle.WebkitMaskImage = TOP_SAFE_AREA_GRADIENT_MASK;
  } else if (variant === "blur") {
    managedStyle.backdropFilter = style?.backdropFilter ?? "blur(12px)";
    managedStyle.WebkitBackdropFilter =
      style?.WebkitBackdropFilter ?? "blur(12px)";
  }
  return (
    <div aria-hidden className={className} style={managedStyle}>
      {children}
    </div>
  );
}
