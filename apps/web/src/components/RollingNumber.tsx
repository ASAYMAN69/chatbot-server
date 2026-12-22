import { cn } from '../utils/format';

interface RollingNumberProps {
  value: number;
  format: (value: number) => string;
  className?: string;
}

const DIGITS = Array.from({ length: 10 }, (_, i) => i);

function isDigit(char: string): boolean {
  return char >= '0' && char <= '9';
}

/**
 * Casino-style rolling digits. Only digits animate; currency signs, commas
 * and suffixes stay static. Screen readers get the formatted value once.
 */
export function RollingNumber({ value, format, className }: RollingNumberProps) {
  const formatted = format(value);
  const chars = Array.from(formatted);

  return (
    <span className={cn('rolling-number font-mono-num', className)}>
      <span className="rolling-sr">{formatted}</span>
      <span className="rolling-number-visual" aria-hidden="true">
        {chars.map((char, index) =>
          isDigit(char) ? (
            <span key={index} className="rolling-digit">
              <span
                className="rolling-digit-strip"
                style={{ transform: `translateY(-${Number(char)}em)` }}
              >
                {DIGITS.map((digit) => (
                  <span key={digit}>{digit}</span>
                ))}
              </span>
            </span>
          ) : (
            <span key={index} className="rolling-char">
              {char}
            </span>
          ),
        )}
      </span>
    </span>
  );
}
