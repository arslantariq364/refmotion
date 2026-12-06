"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { IconArrowLeft } from "@/components/icons";
import { CaptionField, ExtrasFields, LengthField, NicheField, PlatformField, ToneField, VoiceField } from "@/components/ProfileFields";
import { DEFAULT_PROFILE, loadProfile, saveProfile } from "@/lib/client";
import type { Profile } from "@/lib/types";

export default function Preferences() {
  const router = useRouter();
  const [profile, setProfile] = useState<Profile | null>(null);

  useEffect(() => {
    document.title = "Preferences · WildCut";
    setProfile(loadProfile() ?? DEFAULT_PROFILE);
  }, []);

  if (!profile) return <div className="page narrow" aria-busy="true" />;

  const set = <K extends keyof Profile>(key: K, value: Profile[K]) => setProfile((p) => (p ? { ...p, [key]: value } : p));

  return (
    <form
      className="page narrow stack-l"
      onSubmit={(e) => {
        e.preventDefault();
        saveProfile(profile);
        router.push("/");
      }}
    >
      <div className="stack-s">
        <Link href="/" className="back-link">
          <IconArrowLeft /> Back
        </Link>
        <h1>Preferences</h1>
        <p className="lede">These shape every new video. Videos you've already made stay as they are.</p>
      </div>
      <NicheField profile={profile} set={set} />
      <ToneField profile={profile} set={set} />
      <PlatformField profile={profile} set={set} />
      <LengthField profile={profile} set={set} />
      <VoiceField profile={profile} set={set} />
      <CaptionField profile={profile} set={set} />
      <ExtrasFields profile={profile} set={set} />
      <div className="actions sticky-actions">
        <button type="submit" className="btn btn-primary grow">
          Save preferences
        </button>
      </div>
    </form>
  );
}
