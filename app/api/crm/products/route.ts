import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabaseAdmin';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

function buildVariantTitle(baseTitle: string, color?: string | null, size?: string | null): string {
  const parts: string[] = [];
  const cleanColor = (color || '').trim();
  const cleanSize = (size || '').trim();

  if (cleanColor && cleanColor.toLowerCase() !== 'standard') {
    parts.push(cleanColor);
  }
  if (cleanSize && cleanSize.toLowerCase() !== 'one size') {
    parts.push(cleanSize);
  }

  return parts.length > 0 ? `${baseTitle} (${parts.join(', ')})` : baseTitle;
}

function buildVariantSku(
  variantSku?: string | null,
  supplierSku?: string | null,
  baseSku?: string | null,
  color?: string | null,
  size?: string | null
): string | null {
  const direct = (variantSku || supplierSku || '').trim();
  if (direct) return direct;

  const base = (baseSku || '').trim();
  if (!base) return null;

  const suffix = [color, size]
    .map((s) => (s || '').trim())
    .filter((s) => s && s.toLowerCase() !== 'standard' && s.toLowerCase() !== 'one size')
    .join('-');

  return suffix ? `${base}-${suffix}` : base;
}

export async function GET(request: Request) {
  const apiKey = request.headers.get('x-api-key');
  const expectedKey = process.env.CRM_API_KEY;

  if (!expectedKey) {
    return NextResponse.json(
      { success: false, error: 'CRM_API_KEY is not configured' },
      { status: 500 }
    );
  }

  if (apiKey !== expectedKey) {
    return NextResponse.json(
      { success: false, error: 'Unauthorized' },
      { status: 401 }
    );
  }

  try {
    const { searchParams } = new URL(request.url);
    const page = Math.max(0, Number(searchParams.get('page') || 0) || 0);
    const limit = Math.min(100, Math.max(10, Number(searchParams.get('limit') || 25) || 25));
    const from = page * limit;
    const to = from + limit - 1;

    const [{ data: products, error: prodErr }, { data: categories }, { data: suppliers }] =
      await Promise.all([
        supabaseAdmin
          .from('products')
          .select('id, title, slug, base_price, vendor_article, brand, category_id, supplier_id')
          .order('id', { ascending: true })
          .range(from, to),
        supabaseAdmin.from('categories').select('id, name'),
        supabaseAdmin.from('suppliers').select('id, markup_percent'),
      ]);

    if (prodErr) {
      return NextResponse.json(
        { success: false, error: prodErr.message },
        { status: 500 }
      );
    }

    const rows = products || [];
    const productIds = rows.map((p) => p.id);

    const variantsByProduct = new Map<
      string,
      Array<{
        color?: string | null;
        size?: string | null;
        price?: number | null;
        sku?: string | null;
        supplier_sku?: string | null;
      }>
    >();

    if (productIds.length > 0) {
      const vPageSize = 1000;
      for (let vFrom = 0; vFrom < 10000; vFrom += vPageSize) {
        const { data: variants } = await supabaseAdmin
          .from('product_variants')
          .select('product_id, color, size, price, sku, supplier_sku')
          .in('product_id', productIds)
          .range(vFrom, vFrom + vPageSize - 1);

        if (!variants || variants.length === 0) break;

        for (const v of variants) {
          const list = variantsByProduct.get(v.product_id) || [];
          list.push(v);
          variantsByProduct.set(v.product_id, list);
        }

        if (variants.length < vPageSize) break;
      }
    }

    const catMap = new Map(
      (categories || []).map((c) => [c.id, String(c.name || '')])
    );
    const supplierMarkupMap = new Map(
      (suppliers || []).map((s) => [s.id, Number(s.markup_percent) || 0])
    );

    const DEFAULT_MARKUP_PERCENT = 63;

    const calcCostPrice = (salePrice: number, markupPercent: number): number => {
      if (salePrice <= 0) return 0;
      const effectiveMarkup = markupPercent > 0 ? markupPercent : DEFAULT_MARKUP_PERCENT;
      return Number((salePrice / (1 + effectiveMarkup / 100)).toFixed(2));
    };

    const items: Array<{
      title: string;
      sku: string | null;
      price: number;
      costPrice: number;
      category: string;
      brand: string | null;
    }> = [];

    for (const p of rows) {
      const baseTitle = String(p.title || '').trim();
      if (!baseTitle) continue;

      const basePrice = Number(p.base_price) || 0;
      const baseSku = String(p.vendor_article || p.slug || '').trim() || null;
      const category = (p.category_id && catMap.get(p.category_id)) || 'B2B Каталог';
      const brand = p.brand ? String(p.brand).trim() || null : null;
      const markupPercent = p.supplier_id
        ? supplierMarkupMap.get(p.supplier_id) || 0
        : 0;
      const variants = variantsByProduct.get(p.id) || [];

      if (variants.length === 0) {
        items.push({
          title: baseTitle,
          sku: baseSku,
          price: basePrice,
          costPrice: calcCostPrice(basePrice, markupPercent),
          category,
          brand,
        });
        continue;
      }

      const seenVariantKeys = new Set<string>();
      for (const v of variants) {
        const title = buildVariantTitle(baseTitle, v.color, v.size);
        const sku = buildVariantSku(v.sku, v.supplier_sku, baseSku, v.color, v.size);
        const dedupKey = `${(sku || '').toLowerCase()}::${title.toLowerCase()}`;
        if (seenVariantKeys.has(dedupKey)) continue;
        seenVariantKeys.add(dedupKey);

        const price =
          typeof v.price === 'number' && v.price > 0 ? v.price : basePrice;

        items.push({
          title,
          sku,
          price,
          costPrice: calcCostPrice(price, markupPercent),
          category,
          brand,
        });
      }
    }

    return NextResponse.json({
      success: true,
      page,
      limit,
      hasMore: rows.length === limit,
      total: items.length,
      products: items,
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Internal server error';
    return NextResponse.json(
      { success: false, error: message },
      { status: 500 }
    );
  }
}
