/**
 * Texto de la sección «Aprendizaje continuo» de la metodología (model.json → /modelo): que diga lo que hace el código
 * hoy y no vuelva a cifras o frases ya corregidas (cifras de la primera ronda fijadas a mano, «antes de cada build»,
 * rotación por «semana ISO k mod 4», «se publican todas las rondas»).
 */
import { describe, expect, it } from 'vitest';
import { RULE, adjustedIndex, adjustedQuantile, rotationFor } from '../../pipeline/learning/autotune';
import { ROTATION_SLOTS, TUNABLE_PARAMS } from '../../pipeline/learning/params';
import { LEARNING_ROUNDS } from '../../pipeline/learning/publish';
import { learningSection } from '../../pipeline/publish/methodology';

const section = learningSection();
const text = section.body.join('\n');

describe('metodología: Aprendizaje continuo', () => {
  it('describe la rotación con la cuenta real de semanas (lunes 29-dic-2025, sin reiniciar con el año)', () => {
    expect(text).toContain('semanas completas desde el lunes 29-dic-2025');
    expect(text).toContain(`módulo ${ROTATION_SLOTS}`);
    // el ejemplo del texto sale del código: la semana del lunes 30-nov-2026 es del turno 0
    expect(rotationFor(new Date(Date.UTC(2026, 10, 30))).slot).toBe(0);
    expect(text).toContain('semana ISO 49, es del turno 0');
    expect(text).not.toMatch(/semana k ⇒|semana ISO \(semana k/);
  });

  it('da el límite corregido de Bonferroni con el estadístico de orden que usa el código (996.ª, 99,6 %)', () => {
    const order = adjustedIndex(adjustedQuantile(6), RULE.reps) + 1;
    expect(order).toBe(996);
    expect(text).toContain('la réplica 996.ª de las ordenadas, el 99,6 %');
  });

  it('un solo cambio por ronda y enmiendas fechadas', () => {
    expect(text).toContain('Como mucho UN cambio por ronda');
    expect(text).toContain('pre-registrada el 3-dic-2026');
    expect(text).toMatch(/1\) 3-dic-2026, escrita después de ver una primera ejecución local/);
    expect(text).toMatch(/2\) 3-dic-2026, tras la revisión del sistema desplegado/);
  });

  it('no promete publicar todas las rondas: solo las últimas LEARNING_ROUNDS', () => {
    expect(LEARNING_ROUNDS).toBe(12);
    expect(text).toContain(`publica las últimas ${LEARNING_ROUNDS} rondas`);
    expect(text).not.toMatch(/todas las rondas se publican|registro público de cada ronda/i);
  });

  it('no fija cifras de una ronda concreta (remite a la página Aprendizaje)', () => {
    for (const stale of ['1.513', '1.516', '−0,00039', '-0,00039', '−0,00072', '237 partidos', '234 partidos']) {
      expect(text).not.toContain(stale);
    }
    expect(text).toContain('está en la página Aprendizaje');
  });

  it('el autoajuste se comprueba DESPUÉS del despliegue, no antes de cada build', () => {
    expect(text).not.toContain('antes de cada build');
    expect(text).toContain('al terminar cada build publicado (después del despliegue)');
    expect(text).toContain('se aplica desde la siguiente actualización');
  });

  it('explica las anuladas y la cadencia con el latido', () => {
    expect(text).toContain('ANULADA');
    expect(text).toMatch(/reprogramado/);
    expect(text).toContain('«latido»');
    expect(text).toContain('solo como respaldo, cada 2 horas');
  });

  it('dice que el holdout del banco ya no es una prueba intacta (sin invalidar las miradas con fecha)', () => {
    expect(text).toContain('ya no sirve como prueba intacta');
    expect(text).toContain('siguen valiendo como resultados con fecha');
    expect(text).not.toMatch(/no «gasta|no gasta[n]? el holdout/);
  });

  it('lista cada parámetro ajustable con coma decimal', () => {
    for (const p of TUNABLE_PARAMS) expect(text).toContain(`(${p.id}, turno ${p.slot})`);
    // ningún valor con punto decimal en las líneas de parámetros (la página /modelo no localiza decimales)
    const lines = section.body.filter((l) => TUNABLE_PARAMS.some((p) => l.includes(`(${p.id}, turno`)));
    expect(lines).toHaveLength(TUNABLE_PARAMS.length);
    for (const l of lines) expect(l).not.toMatch(/\d\.\d/);
  });
});
