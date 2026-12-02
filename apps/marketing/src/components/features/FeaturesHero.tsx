export function FeaturesHero(): JSX.Element {
  return (
    <section className="bg-aurora">
      <div className="mx-auto max-w-screen px-4 pb-10 pt-14 sm:px-6 sm:pt-20 lg:px-8 lg:pb-12">
        <div className="mx-auto max-w-2xl text-center">
          <p className="eyebrow animate-fade-in">Five jobs · one workspace</p>
          <h1 className="mt-4 animate-fade-in-up font-display text-4xl font-semibold leading-[1.08] tracking-tight text-ink-1 sm:text-5xl lg:text-6xl">
            Everything you need to run a screen network.
          </h1>
          <p className="mx-auto mt-4 max-w-xl animate-fade-in-up text-base text-ink-2 sm:text-lg">
            Designer, scheduler, media library, analytics, and integrations in
            one tool. Each section below is a real shipped feature, not a
            roadmap promise.
          </p>
        </div>
      </div>
    </section>
  );
}
