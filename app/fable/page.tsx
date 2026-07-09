import { ChannelSection } from "@/components/fable/ChannelSection";
import { DepthSection } from "@/components/fable/DepthSection";
import { DropletSection } from "@/components/fable/DropletSection";
import { FableFooter } from "@/components/fable/FableFooter";
import { FableNav } from "@/components/fable/FableNav";
import { GrindMarquee } from "@/components/fable/GrindMarquee";
import { HeroSection } from "@/components/fable/HeroSection";
import { PoolsSection } from "@/components/fable/PoolsSection";

/**
 * THE RIPPLE FIELD - one continuous dark-water world.
 * Server shell only; every moving part is a client leaf island.
 * (No <main> here: the app shell already provides one.)
 */
export default function FablePage() {
  return (
    <div className="relative">
      <FableNav />
      <HeroSection />
      <GrindMarquee />
      <ChannelSection />
      <PoolsSection />
      <DepthSection />
      <DropletSection />
      <FableFooter />
    </div>
  );
}
