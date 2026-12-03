import { useEffect } from 'react';
import { Activity, BookOpenCheck, Gavel, GraduationCap, History, Lock, RefreshCw, SlidersHorizontal } from 'lucide-react';
import { Disclaimer, ErrorState, PageHeader, PageSkeleton, Section, cx } from '../components';
import { useLearning } from '../lib/data';
import { useNow, useReducedMotion } from '../lib/hooks';
import { dateTime, plural } from '../lib/format';
import { BacktestBlock, CadenceStrip, HowItLearns, LinksList, LiveBlock, NextReview, ParamsList, RoundsTimeline, RuleList, StatusHero } from './learning/parts';

const JUMPS = [
  { id: 'en-vivo', label: 'En vivo' },
  { id: 'ajustes', label: 'Ajustes automáticos' },
  { id: 'actualizacion', label: 'Actualización' },
  { id: 'backtest', label: 'Reconstruido' },
  { id: 'como-aprende', label: 'Cómo aprende' },
];

/** Saltos dentro de la página (botones: con HashRouter un «#ancla» cambiaría de ruta). */
function JumpNav() {
  const reduced = useReducedMotion();
  return (
    <nav aria-label="Apartados de la página" className="flex flex-wrap gap-2">
      {JUMPS.map((j) => (
        <button
          key={j.id}
          type="button"
          className="chip hover:border-line-strong hover:text-ink-1"
          onClick={() => {
            const el = document.getElementById(j.id);
            if (!el) return;
            el.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'start' });
            const h = document.getElementById(`${j.id}-title`);
            h?.setAttribute('tabindex', '-1');
            h?.focus({ preventScroll: true });
          }}
        >
          {j.label}
        </button>
      ))}
    </nav>
  );
}

export default function LearningPage() {
  const { data, error, loading, reload } = useLearning();
  const now = useNow(60_000).getTime();

  useEffect(() => {
    const prev = document.title;
    document.title = 'Aprendizaje del modelo · FutStat Lab';
    return () => {
      document.title = prev;
    };
  }, []);

  if (loading && !data) return <PageSkeleton />;
  if (error || !data) return <ErrorState error={error} onRetry={reload} />;

  const { live, backtest, tuning, updates } = data;
  const adopted = tuning.history.length;
  const sectionCls = 'scroll-mt-24';

  return (
    // break-words: un texto largo sin espacios de learning.json (motivo, objetivo, nota…) se parte en su bloque en vez de
    // ensanchar toda la página en el móvil; los elementos flex que lo necesitan llevan además min-w-0 [overflow-wrap:anywhere]
    <div className="space-y-10 break-words">
      <div className="space-y-6">
        <PageHeader
          eyebrow="Registro en vivo · revisión semanal"
          title="Aprendizaje del modelo"
          description="¿Mejora el modelo con el tiempo? Aquí se ve con predicciones guardadas antes de cada partido, comparadas con el mercado, y con la revisión semanal que decide si cambia algún ajuste. También cuando no mejora nada."
        >
          <JumpNav />
        </PageHeader>
        <StatusHero file={data} now={now} />
      </div>

      <Section
        id="en-vivo"
        className={sectionCls}
        eyebrow={`En vivo · ${plural(live.settled, 'partido liquidado', 'partidos liquidados')}`}
        title="Registro en vivo"
        icon={<Lock />}
        description="Probabilidades publicadas antes del partido y congeladas al empezar. Se puntúan a los 90 minutos. Es la única prueba de que el modelo acierta de verdad, sin reconstrucciones."
      >
        <LiveBlock live={live} />
      </Section>

      <Section
        id="ajustes"
        className={sectionCls}
        eyebrow={adopted ? `${plural(adopted, 'cambio adoptado', 'cambios adoptados')} desde el inicio` : 'Campeón contra aspirante'}
        title="Ajustes automáticos"
        icon={<Gavel />}
        description="Cada semana se prueban 3 ajustes internos del modelo contra sus valores vecinos. Solo se cambia uno si la evidencia lo pide; cada decisión se explica abajo."
      >
        <div className="grid gap-6 xl:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
          <div className="min-w-0 space-y-4">
            <NextReview tuning={tuning} now={now} />
            <RoundsTimeline rounds={tuning.rounds} />
          </div>
          <div className="min-w-0 space-y-4">
            <h3 className="flex items-center gap-2 font-display text-[17px] font-bold uppercase tracking-wide text-ink-1">
              <SlidersHorizontal className="h-4 w-4 text-accent-text" aria-hidden="true" />
              Parámetros activos
            </h3>
            <ParamsList params={tuning.params} history={tuning.history} />
            <RuleList rule={tuning.rule} />
          </div>
        </div>
      </Section>

      <Section
        id="actualizacion"
        className={sectionCls}
        eyebrow="Actualización constante"
        title="Ritmo de actualización"
        icon={<Activity />}
        description="Las publicaciones de los últimos días: cuantas más y más regulares, antes entran los resultados y las cuotas nuevas en las predicciones."
      >
        <CadenceStrip updates={updates} now={now} />
      </Section>

      <Section
        id="backtest"
        className={sectionCls}
        eyebrow="Reconstruido (backtest)"
        title="Backtest de las últimas semanas"
        icon={<RefreshCw />}
        description="Partidos de las últimas semanas predichos de nuevo con los datos anteriores a cada uno. Sirve de referencia mientras el registro en vivo es joven, pero es una reconstrucción: por eso va aparte y nunca se mezcla con él."
      >
        <BacktestBlock backtest={backtest} />
      </Section>

      <Section id="como-aprende" className={sectionCls} eyebrow="Explicación" title="Cómo aprende" icon={<BookOpenCheck />}>
        <HowItLearns notes={data.notes} />
      </Section>

      {data.links.length > 0 && (
        <Section id="historiales" eyebrow="Más historiales" title="Resultados de cada sección" icon={<History />}>
          <LinksList links={data.links} />
        </Section>
      )}

      <p className={cx('flex items-start gap-1.5 text-[12px] text-ink-3')}>
        <GraduationCap className="mt-px h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        Generado el {dateTime(data.generatedAt)} · {plural(live.records, 'predicción', 'predicciones')} en el registro. El rendimiento pasado no garantiza resultados futuros.
      </p>
      <Disclaimer compact />
    </div>
  );
}
