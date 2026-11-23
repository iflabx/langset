export type GuideSection = { id: string; title: string; html: string; text: string };
export type Guide = { slug: string; title: string; intro: string; sections: GuideSection[] };
