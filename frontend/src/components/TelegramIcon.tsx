export default function TelegramIcon({ size = 20, className = '' }: { size?: number; className?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="currentColor"
      className={className}
      aria-hidden
    >
      <path d="M21.94 4.66a1.2 1.2 0 0 0-1.24-.17L3.4 11.3c-.86.33-.85 1.55.02 1.86l4.4 1.55 1.7 5.2c.24.74 1.2.94 1.74.36l2.46-2.6 4.28 3.16c.62.46 1.52.13 1.7-.63l3.3-14.3a1.2 1.2 0 0 0-.06-.24ZM9.7 14.3l8.86-5.5-6.9 6.46-.28 2.86-1.68-3.82Z" />
    </svg>
  );
}
