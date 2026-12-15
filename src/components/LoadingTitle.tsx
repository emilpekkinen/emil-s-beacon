import { useEffect, useState } from "react";

const WORDS = [
  "Accomplishing", "Actioning", "Actualizing", "Architecting", "Baking", "Beaming",
  "Beboppin'", "Befuddling", "Billowing", "Blanching", "Bloviating", "Boogieing",
  "Boondoggling", "Booping", "Bootstrapping", "Brewing", "Bunning", "Burrowing",
  "Calculating", "Canoodling", "Caramelizing", "Cascading", "Catapulting", "Cerebrating",
  "Channeling", "Channelling", "Choreographing", "Churning", "Clauding", "Coalescing",
  "Cogitating", "Combobulating", "Composing", "Computing", "Concocting", "Considering",
  "Contemplating", "Cooking", "Crafting", "Creating", "Crunching", "Crystallizing",
  "Cultivating", "Deciphering", "Deliberating", "Determining", "Dilly-dallying",
  "Discombobulating", "Doing", "Doodling", "Drizzling", "Ebbing", "Effecting",
  "Elucidating", "Embellishing", "Enchanting", "Envisioning", "Evaporating", "Fermenting",
  "Fiddle-faddling", "Finagling", "Flambéing", "Flibbertigibbeting", "Flowing",
  "Flummoxing", "Fluttering", "Forging", "Forming", "Frolicking", "Frosting",
  "Gallivanting", "Galloping", "Garnishing", "Generating", "Gesticulating", "Germinating",
  "Gitifying", "Grooving", "Gusting", "Harmonizing", "Hashing", "Hatching", "Herding",
  "Honking", "Hullaballooing", "Hyperspacing", "Ideating", "Imagining", "Improvising",
  "Incubating", "Inferring", "Infusing", "Ionizing", "Jitterbugging", "Julienning",
  "Kneading", "Leavening", "Levitating", "Lollygagging", "Manifesting", "Marinating",
  "Meandering", "Metamorphosing", "Misting", "Moonwalking", "Moseying", "Mulling",
  "Mustering", "Musing", "Nebulizing", "Nesting", "Newspapering", "Noodling",
  "Nucleating", "Orbiting", "Orchestrating", "Osmosing", "Perambulating", "Percolating",
  "Perusing", "Philosophising", "Photosynthesizing", "Pollinating", "Pondering",
  "Pontificating", "Pouncing", "Precipitating", "Prestidigitating", "Processing",
  "Proofing", "Propagating", "Puttering", "Puzzling", "Quantumizing", "Razzle-dazzling",
  "Razzmatazzing", "Recombobulating", "Reticulating", "Roosting", "Ruminating",
  "Sautéing", "Scampering", "Schlepping", "Scurrying", "Seasoning", "Shenaniganing",
  "Shimmying", "Simmering", "Skedaddling", "Sketching", "Slithering", "Smooshing",
  "Sock-hopping", "Spelunking", "Spinning", "Sprouting", "Stewing", "Sublimating",
  "Swirling", "Swooping", "Symbioting", "Synthesizing", "Tempering", "Thinking",
  "Thundering", "Tinkering", "Tomfoolering", "Topsy-turvying", "Transfiguring",
  "Transmuting", "Twisting", "Undulating", "Unfurling", "Unravelling", "Vibing",
  "Waddling", "Wandering", "Warping", "Whatchamacalliting", "Whirlpooling", "Whirring",
  "Whisking", "Wibbling", "Working", "Wrangling", "Zesting", "Zigzagging",
];

const SPINNER_FRAMES = ["·", "✢", "✳", "✶", "✻", "✽", "✻", "✶", "✳", "✢"];
const SPINNER_INTERVAL_MS = 120;
const WORD_INTERVAL_MS = 2200;

const randomIndex = (exclude = -1) => {
  let next = Math.floor(Math.random() * WORDS.length);
  if (next === exclude) next = (next + 1) % WORDS.length;
  return next;
};

interface LoadingTitleProps {
  /** Read by screen readers and search engines in place of the animation. */
  label: string;
}

const LoadingTitle = ({ label }: LoadingTitleProps) => {
  const [wordIndex, setWordIndex] = useState(() => randomIndex());
  const [frame, setFrame] = useState(0);

  useEffect(() => {
    const wordTimer = setInterval(
      () => setWordIndex((current) => randomIndex(current)),
      WORD_INTERVAL_MS,
    );
    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const spinnerTimer = reduceMotion
      ? undefined
      : setInterval(
          () => setFrame((current) => (current + 1) % SPINNER_FRAMES.length),
          SPINNER_INTERVAL_MS,
        );
    return () => {
      clearInterval(wordTimer);
      clearInterval(spinnerTimer);
    };
  }, []);

  return (
    <h1 className="text-2xl sm:text-4xl font-bold tracking-tight text-foreground whitespace-nowrap">
      <span className="sr-only">{label}</span>
      <span aria-hidden="true" className="inline-flex items-baseline justify-center">
        <span className="inline-block w-[1.5ch] text-center text-primary">
          {SPINNER_FRAMES[frame]}
        </span>
        <span key={wordIndex} className="ml-2 inline-block animate-fade-in">
          {WORDS[wordIndex]}…
        </span>
      </span>
    </h1>
  );
};

export default LoadingTitle;
