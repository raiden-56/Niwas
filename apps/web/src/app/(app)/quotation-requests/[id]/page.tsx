import { demoParams } from '@/lib/demo-params';
import View from './view';

// The screen itself is in view.tsx. This wrapper only exists so the read-only demo, which is
// published as plain files, knows which records to write a page for. A normal build lists none.
export function generateStaticParams() {
  return demoParams('quotation-requests');
}

export default function Page() {
  return <View />;
}
