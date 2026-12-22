import type { SVGProps } from "react";

interface TwiggyMarkProps extends SVGProps<SVGSVGElement> {
  size?: number;
  decorative?: boolean;
}

export function TwiggyMark({
  size = 24,
  decorative = false,
  ...props
}: TwiggyMarkProps) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="currentColor"
      role={decorative ? undefined : "img"}
      aria-label={decorative ? undefined : "Twiggy"}
      aria-hidden={decorative || undefined}
      {...props}
    >
      <rect x="2" y="4" width="13" height="3" rx=".75" />
      <rect x="18" y="4" width="4" height="3" rx=".75" />
      <path d="M2 10H15V19.54A10 10 0 0 1 2 10Z" />
      <path d="M18 10H22A10 10 0 0 1 18 18Z" />
    </svg>
  );
}