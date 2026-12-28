import type { CSSProperties } from 'react'

import type { Product } from '@/payload-types'
import { getPromoPercentForProduct } from '@/lib/promotions'
import type { Promotion } from '@/payload-types'

import { ProductCard } from './ProductCard'
import { productGridClassName } from './product-grid-class'

type ProductGridProps = {
  products: Product[]
  promotions?: Promotion[]
}

/**
 * The cards alone, without the grid around them. The shop appends one batch of
 * these per loaded page into a single grid (see InfiniteProducts).
 */
export function ProductGridItems({ products, promotions = [] }: ProductGridProps) {
  return (
    <>
      {products.map((product, i) => (
        /* Wrapper carries the entry animation and its stagger index so the card
           itself stays a pure presentation component. */
        <div
          key={product.id}
          className="bh-rise h-full"
          style={{ '--bh-i': i % 8 } as CSSProperties}
        >
          <ProductCard
            product={product}
            promoPercent={getPromoPercentForProduct(product.id, promotions)}
          />
        </div>
      ))}
    </>
  )
}

export function ProductGrid({ products, promotions = [] }: ProductGridProps) {
  if (!products.length) return null

  return (
    <div className={productGridClassName}>
      <ProductGridItems products={products} promotions={promotions} />
    </div>
  )
}
