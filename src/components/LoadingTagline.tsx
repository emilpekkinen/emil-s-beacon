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
// Spinner (2ch) + gap (1ch) + a typical word with its ellipsis, so the line
// looks centered under the name for most words.
const BOX_WIDTH_CH = 3 + 11;

const randomIndex = (exclude = -1) => {
  let next = Math.floor(Math.random() * WORDS.length);
  if (next === exclude) next = (next + 1) % WORDS.length;
  return next;
};

const LoadingTagline = () => {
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
    <p
      aria-hidden="true"
      className="flex justify-center text-muted-foreground text-sm sm:text-base whitespace-nowrap"
    >
      {/* Fixed-width, left-aligned box: the spinner and the word's first letter
          never move, whatever the word's length. Long words overflow to the right. */}
      <span className="flex items-baseline text-left" style={{ width: BOX_WIDTH_CH + "ch" }}>
        <span className="inline-block w-[2ch] shrink-0 text-center">{SPINNER_FRAMES[frame]}</span>
        <span key={wordIndex} className="ml-[1ch] inline-block animate-word-in">
          {WORDS[wordIndex]}…
        </span>
      </span>
    </p>
  );
};

export default LoadingTagline;
