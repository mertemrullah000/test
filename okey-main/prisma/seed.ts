import { PrismaClient } from '@prisma/client';
import bcrypt from 'bcryptjs';

const prisma = new PrismaClient();

async function main() {
  console.log('Seeding database...');

  const testPassword = await bcrypt.hash('test123', 12);

  await prisma.user.upsert({
    where: { email: 'test@okey.com' },
    update: {},
    create: {
      email: 'test@okey.com',
      username: 'TestPlayer',
      passwordHash: testPassword,
      displayName: 'Test Player',
      coins: 50000,
      emailVerified: new Date(),
      statistics: {
        create: {
          gamesPlayed: 0,
          gamesWon: 0,
          rankingPoints: 1000,
        },
      },
    },
  });

  console.log('Test user created: test@okey.com / test123');
}

main()
  .catch((e) => {
    console.error('Seeding failed:', e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
