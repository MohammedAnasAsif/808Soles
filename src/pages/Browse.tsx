import { Link, useParams, useSearchParams } from 'react-router';
import { getBrowse, getExplore } from '../yt/api';
import { useAsync } from '../lib/hooks';
import { Empty, ErrorView, Loading, Page } from '../components/Page';
import { ShelfView } from '../components/Shelf';
import { LayoutGrid } from 'lucide-react';

const musicLanguages = [
  ['বাংলা', 'Bengali'], ['中文', 'Mandarin Chinese'], ['English', 'English'],
  ['Français', 'French'], ['Deutsch', 'German'], ['ગુજરાતી', 'Gujarati'],
  ['हिन्दी', 'Hindi'], ['Bahasa Indonesia', 'Indonesian'], ['日本語', 'Japanese'],
  ['ಕನ್ನಡ', 'Kannada'], ['한국어', 'Korean'], ['മലയാളം', 'Malayalam'],
  ['मराठी', 'Marathi'], ['ਪੰਜਾਬੀ', 'Punjabi'], ['Português', 'Portuguese'],
  ['العربية', 'Arabic'], ['Русский', 'Russian'], ['Español', 'Spanish'],
  ['தமிழ்', 'Tamil'], ['తెలుగు', 'Telugu'], ['ไทย', 'Thai'],
  ['Türkçe', 'Turkish'], ['اردو', 'Urdu'], ['Tiếng Việt', 'Vietnamese'],
];

export default function Browse() {
  const { data, error, loading, reload } = useAsync(getExplore, []);
  return (
    <Page title="New">
      <section className="mb-6 px-gutter">
        <h2 className="section-title mb-3">Explore by language</h2>
        <div className="hscroll -mx-[var(--gutter)] flex gap-2 px-gutter pb-1">
          {musicLanguages.map(([name, query]) => (
            <Link key={query} to={`/search?${new URLSearchParams({ q: `${query} music`, f: 'playlist' })}`}
              className="shrink-0 rounded-full bg-fill px-3.5 py-1.5 text-[14px] font-medium">
              {name}
            </Link>
          ))}
        </div>
      </section>
      {loading && !data && <Loading />}
      {error && !data && <ErrorView error={error} retry={reload} />}
      {data?.map((s, i) => <ShelfView key={s.title + i} shelf={s} />)}
    </Page>
  );
}

/** Mood & genre categories and "See All" pages. */
export function Mood() {
  const { id = '' } = useParams();
  const [sp] = useSearchParams();
  const params = sp.get('p') ?? undefined;
  const { data, error, loading, reload } = useAsync(() => getBrowse(id, params), [id, params]);
  return (
    <Page title={data?.title || undefined} back>
      {loading && !data && <Loading />}
      {error && !data && <ErrorView error={error} retry={reload} />}
      {data && !data.shelves.length && <Empty icon={<LayoutGrid className="h-10 w-10" />} title="Nothing here" text="YouTube Music returned an empty page." />}
      {data?.shelves.map((s, i) => <ShelfView key={s.title + i} shelf={s} />)}
    </Page>
  );
}
