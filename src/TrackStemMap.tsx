import type { AnalysisResult } from './analysis';
import { automaticStemForScoreTrack } from './analysisTrack';
import { t } from './i18n';
import type { ScoreDocument } from './ScoreStudio';

/**
 * Which separated track (stem) belongs to each score track. Shown when the score has its own
 * tracks (e.g. an imported Guitar Pro file); every track starts on "automatic", by name and
 * instrument, and can be set by hand. Several tracks may share one stem (rhythm and lead guitar).
 */
export function TrackStemMap({
  document: doc,
  analysis,
  onChange,
  disabled,
}: {
  document: ScoreDocument;
  analysis: AnalysisResult;
  /** undefined = automatic again, null = no stem. */
  onChange: (track: number, stem: number | null | undefined) => void;
  disabled?: boolean;
}) {
  const stemName = (id: number | null) =>
    id === null ? t('none') : (analysis.stems.find((s) => s.id === id)?.name ?? t('none'));
  const chosenByHand = doc.tracks.filter((track) => doc.stemMap?.[track.id] !== undefined).length;
  return (
    <section className="track-stem-map" aria-label={t('Score tracks and separated tracks')}>
      <div className="track-stem-map-heading">
        <h3>{t('Score tracks and separated tracks')}</h3>
        <span>{chosenByHand > 0 ? t('{count} set by hand', { count: chosenByHand }) : t('Automatic')}</span>
      </div>
      <p>
        {t(
          'Which separated track sounds for each score track, e.g. when a track is soloed. Several tracks can share one, such as rhythm and lead guitar.',
        )}
      </p>
      <table>
        <thead>
          <tr>
            <th>{t('Track')}</th>
            <th>{t('Separated track')}</th>
          </tr>
        </thead>
        <tbody>
          {doc.tracks.map((track) => {
            const own = doc.stemMap?.[track.id];
            const value = own === undefined ? 'auto' : own === null ? 'none' : String(own);
            return (
              <tr key={track.id}>
                <td>{track.name}</td>
                <td>
                  <select
                    value={value}
                    disabled={disabled}
                    aria-label={t('Separated track for {name}', { name: track.name })}
                    onChange={(e) => {
                      const next = e.target.value;
                      onChange(track.id, next === 'auto' ? undefined : next === 'none' ? null : Number(next));
                    }}
                  >
                    <option value="auto">
                      {t('Automatic ({name})', {
                        name: stemName(automaticStemForScoreTrack(doc, analysis, track.id)),
                      })}
                    </option>
                    {analysis.stems.map((stem) => (
                      <option key={stem.id} value={String(stem.id)}>
                        {stem.name}
                      </option>
                    ))}
                    <option value="none">{t('none')}</option>
                  </select>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </section>
  );
}
