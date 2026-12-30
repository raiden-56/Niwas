import { ButtonLink } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/States';

export default function ScreenNotFound() {
  return (
    <>
      <title>Not found</title>
      <EmptyState title="Not found" action={<ButtonLink href="/">Go to your home page</ButtonLink>}>
        <p>This record does not exist, or it is not part of your account.</p>
      </EmptyState>
    </>
  );
}
