import type { ReactNode } from "react";

import { MarketingButton, type MarketingButtonProps } from "@/components/marketing-button";

export function MarketingLink({
  href,
  variant,
  size,
  children,
}: {
  href: string;
  variant?: MarketingButtonProps["variant"];
  size?: MarketingButtonProps["size"];
  children: ReactNode;
}) {
  return (
    <MarketingButton nativeButton={false} render={<a href={href} />} size={size} variant={variant}>
      {children}
    </MarketingButton>
  );
}
