import { useState, useEffect } from "react";

const days = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"];
const periods = { week: "Эта неделя", previous: "Прошлая" };

export function App() {
  const [period, setPeriod] = useState<keyof typeof periods>("week");
  const [values, setValues] = useState<number[]>();
  const [failure, setFailure] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      const res = await fetch("/api/orders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ period }),
        signal: controller.signal,
      });
      if (!res.ok) throw Error("Orders API unavailable");
      const data: { values: number[] } = await res.json();
      if (!controller.signal.aborted) setValues(data.values);
    }
    load().catch(() => {
      if (!controller.signal.aborted) setFailure(true);
    });
    return () => controller.abort();
  }, [period]);

  return (
    <main>
      <header>
        <h1>Заказы</h1>
        <nav aria-label="Период">
          {Object.entries(periods).map(([key, title]) => (
            <button
              key={key}
              aria-pressed={key === period}
              onClick={() => {
                if (key === period) return;
                setValues(undefined);
                setFailure(false);
                setPeriod(key as keyof typeof periods);
              }}
            >
              {title}
            </button>
          ))}
        </nav>
      </header>
      {failure ? (
        <p role="alert">Не удалось загрузить заказы</p>
      ) : values ? (
        <>
          <div className="total">
            <output>{values.reduce((sum, n) => sum + n, 0)}</output>за 7 дней
          </div>
          <ol aria-label="Заказы по дням">
            {values.map((n, i) => (
              <li key={days[i]}>
                <strong>{n}</strong>
                <span
                  style={{ height: (n / Math.max(1, ...values)) * 78 + "%" }}
                />
                {days[i]}
              </li>
            ))}
          </ol>
        </>
      ) : (
        <p role="status">Загрузка…</p>
      )}
      <footer>Демонстрационные данные</footer>
    </main>
  );
}
