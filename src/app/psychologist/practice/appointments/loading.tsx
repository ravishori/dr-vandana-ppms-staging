import { Container } from "@/components/ui/Container";
import { Section } from "@/components/ui/Section";

export default function Loading() {
  return (
    <Section className="pt-12 md:pt-16">
      <Container>
        <p role="status" aria-live="polite" className="text-text-muted">
          Loading appointments…
        </p>
      </Container>
    </Section>
  );
}
