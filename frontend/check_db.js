import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

async function main() {
  const songs = await prisma.song.findMany({
    orderBy: { createdAt: 'desc' },
    take: 5
  });
  console.log(JSON.stringify(songs, null, 2));
}

main()
  .catch(e => console.error(e))
  .finally(async () => {
    await prisma.$disconnect();
  });
