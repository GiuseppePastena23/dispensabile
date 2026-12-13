import type { SVGProps } from 'react';

const PATHS = {
  pantry: 'M4 8h16M5.5 8v10.5A1.5 1.5 0 0 0 7 20h10a1.5 1.5 0 0 0 1.5-1.5V8M4 4.5h16V8H4zM10 12h4',
  diary: 'M8 6h11M8 12h11M8 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01',
  recipes: 'M12 7c-1.6-1.6-3.7-2.2-7-2.2v12.4c3.3 0 5.4.6 7 2.2 1.6-1.6 3.7-2.2 7-2.2V4.8C15.7 4.8 13.6 5.4 12 7zM12 7v12.4',
  shopping: 'M3 4h2l2.4 10.2A2 2 0 0 0 9.3 16h8.4a2 2 0 0 0 1.9-1.4L21.5 8H6M9.5 19.5h.01M18 19.5h.01',
  add: 'M12 5v14M5 12h14',
  person: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4.5 20a7.5 7.5 0 0 1 15 0',
};

export type IconName = keyof typeof PATHS;

type Props = { name: IconName; size?: number } & SVGProps<SVGSVGElement>;

export default function Icon({ name, size = 20, ...rest }: Props) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...rest}
    >
      <path d={PATHS[name]} />
    </svg>
  );
}
