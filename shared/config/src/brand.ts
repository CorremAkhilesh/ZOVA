/**
 * Single source of truth for the product brand.
 * The brand name, domains and colors must never be hard-coded anywhere else.
 */
const NAME = 'Team Chat';

export const brand = {
  name: NAME,
  tagline: 'Fast, private chat for the Correm team',
  /** The tagline in Hindi, for emails written to people who chose Hindi. */
  taglineHi: 'Correm टीम के लिए तेज़ और निजी चैट',
  description: `${NAME} is fast, private chat for the Correm Advisory team on every device, right in the browser.`,
  company: 'Correm Advisory India Pvt. Ltd.',
  /** The company as people say it ("Correm's IT/server team"). */
  companyShort: 'Correm',
  /** Default profile “about” text for new users. */
  defaultAbout: `Hey there! I'm using ${NAME}`,
  domains: {
    organization: 'corremadvisory.com',
    /** Production: the app, `/v1` and `/socket.io` on one origin (host Nginx; no staging). */
    app: 'teamchat.corremadvisory.com',
  },
  supportEmail: 'nova@corremadvisory.com',
  email: {
    /** Display name used in every outgoing email's "From" header. */
    senderName: NAME,
  },
  colors: {
    /** Deep indigo — primary brand color. */
    primary: '#4F46E5',
    /** Teal — brand accent color. */
    accent: '#14B8A6',
  },
} as const;

export type Brand = typeof brand;
