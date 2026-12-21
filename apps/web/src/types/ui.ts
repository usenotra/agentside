export interface SectionProps {
  id?: string;
  /** Narrows the content column, for text-heavy sections. */
  narrow?: boolean;
  /** Skips the padded content column, for full-bleed children. */
  bleed?: boolean;
}

export interface SectionHeadProps {
  title: string;
}

export interface TextLinkProps {
  href: string;
}

export interface FrameProps {
  class?: string;
}

export interface MockFrameProps {
  title: string;
  subtitle: string;
}
