import '../../../libs/scenaria/ui/index.tsx';
import { createRoot } from 'react-dom/client';

const root = createRoot(document.getElementById('root')!);
if (location.pathname === '/concept-review' || location.pathname === '/concept-review/') {
  const { Preview } = await import('./concept/Preview.tsx');
  document.title = 'Scenaria · Concept review';
  root.render(<Preview />);
} else if (location.pathname === '/production-review' || location.pathname === '/production-review/') {
  const { ProductionReview } = await import('./production/ProductionReview.tsx');
  document.title = 'Scenaria · Production review';
  root.render(<ProductionReview />);
} else if (location.pathname === '/contracts' || location.pathname === '/contracts/') {
  const { Harness } = await import('./Harness.tsx');
  await import('./harness.css');
  document.title = 'Scenaria · Component harness';
  root.render(<main><Harness /></main>);
} else if (location.pathname === '/workspace' || location.pathname === '/workspace/') {
  const { EmberApp } = await import('./EmberApp.tsx');
  root.render(<EmberApp />);
} else {
  const { Editor } = await import('./home/Editor.tsx');
  root.render(<Editor />);
}
